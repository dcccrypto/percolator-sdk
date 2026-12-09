# AssetRiskLimitsV17 devnet census: default vs resolved layout (2026-12-09)

Verdict: **Done, no SDK decode bug, no PR.** `decodeAssetRiskLimitsP1` already resolves the layout itself, and it decodes every live v2.2 record in bounds. The only wrong reads come from calling `assetRiskLimitsAccountOffsetP1(i)` without a layout, and no production caller does that on v2.2 data.

SDK: feat/v22-sdk-growth 6ab989c4 (src/abi/risk-limits-p1.ts). Read-only, public devnet RPC, 2026-12-09T21:38Z.

## Rerun

```
cd ~/agent-work/J-20261209-SDK-REPORT-RISKLIMITSDEVNETCENSUS-census
# node_modules is a symlink to an SDK checkout's node_modules (tsx, @solana/web3.js)
SDK_DIR=<sdk checkout at 6ab989c4> PERCOLATOR_RPC_URL=https://api.devnet.solana.com \
  ./node_modules/.bin/tsx census.mts out > out-summary.json
```

`out/census.json` holds every market's raw base64, both offsets, both decodes and the resolved record hex.

## Scope

getProgramAccounts with a memcmp on magic + VERSION 19 + kind 1 (market) on both v2.2 devnet wrappers. Active assets = slots `0..min(max_market_slots, slotCount)`.

| wrapper | markets | lengths / resolved row | assets |
|---|---|---|---|
| 6kpg2wi7 (SDK `PROGRAM_IDS_DEVNET_V22`) | 71 | 68 × 4059 (B, cap 1), 3 × 14703 (B, cap 5) | 83 |
| 5NGgnU2j (live, prog 30081c90) | 34 | 18 × 4059 (B), 16 × 4107 (D) | 34 |
| **total** | **105** | 89 B, 16 D; 0 geometry errors | **117** |

## Default vs resolved

- Offsets differ on **117/117** records. On v2.2 the default `LAYOUT_V21` is always wrong: asset 0 is 1958 instead of 2006 (B) or 1990 (D), and the stride is 2325 instead of 2661 or 2725.
- The decoded values differ on **100/117**. The other 17 match only because both 64-byte windows happen to be all zero (`sameBytes`).
- Default reads throw: 0. Every default offset still fits inside the account, so **the wrong read is silent**.
- Resolved reads throw: 0. `decodeAssetRiskLimitsP1` matches `decodeAssetRiskLimitsRecordP1(data[assetRiskLimitsAccountOffsetP1(i, g.layout)..])` on 117/117.

Examples (default → resolved):
- PENGU A8XsQe… (B, 4059), asset 0: default reads lpFloorAtoms 55340232221128654849, ext 0, fee 0. Resolved reads lpFloorAtoms 1000000, matcherExtMode 1, maxRequestedFeeBps 100.
- SOL BYFuWy… (B): default reads lpFloor 73786976294838206465 and fee 0. Resolved reads lpFloor 1000000, ext 1, fee 100.
- 5NGg SOL 2xM857… (D, 4107): default reads sideOiCapQ 1, fee 0. Resolved reads lpFloor 1000000, ext 1, fee 100.
- 2xhsLP9N… (B, cap 5), asset 4: default offset 11258 reads sideOiCapQ 2.1e37 and fee 65210. The resolved offset is 12650.

A default read loses the fee channel: it reads fee 0 / ext 0 where the chain stores 100 / 1. That is the same failure as app QA RT5-1.

## Out-of-bounds fields

| decode | strict encoder bounds (band ≤10000, k ≤1e7, OI ≤1e14, fee ≤1023, ext ≤1) | plus lpFloor ≥ 2^64 or reserved0 ≠ 0 |
|---|---|---|
| default | **4** (2xhsLP9N a2, a4; 3vW8VARn a4; 869FCGZE a4) | **72** (lpFloor 69, sideOi 4, fee 1, reserved0 1) |
| resolved | **0** | **0** |

Resolved non-zero records: 57/117. 17 of them have non-zero bytes 42..64, which are the v2.2 Earn senior floor and ADL lane. The P1 record decoder ignores those bytes on purpose.

## Callers without a layout argument

percolator-sdk (git grep at 6ab989c4):
- `src/abi/v22-trade-fee.ts:168` → `decodeAssetRiskLimitsP1(marketData, i)`. Safe: the function resolves the layout inside (:194).
- `src/abi/p2b-lock-exits.ts:162` passes `g.layout`. Safe.
- `assetRiskLimitsAccountOffsetP1(i)` with no layout appears only in tests that build v2.1 buffers: test/p2b-lock-exits.test.ts:222,271; test/risk-limits-p1-branches.test.ts:83; test/risk-limits-p1.test.ts:72-74; test/growth-v19.test.ts:124. All are correct for v2.1.
- **Count on v2.2 data: 0.**

percolator-launch (origin/feat/v22-app 6a077c4a, read-only):
- `app/lib/limits/decode.ts:144` `decodeAssetRiskLimits` uses `marketOffsetsOrNull` → `resolveMarketGeometry` (market-offsets.ts:57). Safe. Its callers are useMarketLimits.ts:386, useSpreadQuoter.ts:84, trade-fee-resolve.ts:26 and market-health.ts:255.
- `app/lib/v22/records.ts:63-64`: with the flag ON it uses the vendored layout-aware ports (v22/sdk/records/risk-limits-p1.ts:199, p2b-lock-exits.ts:166-167). Safe.
- `app/lib/v21/sdk/p2b-lock-exits.ts:166` calls `assetRiskLimitsAccountOffsetP1(i)` with no layout, and records.ts:64 uses installed SDK 8.0.0 `decodeAssetRiskLimitsP1`. Both are reached only on the flag-OFF (v2.1) branch of records.ts. If they ever read a v2.2 market, it would be a silent misread like the rows above.
- **Count on v2.2 data with the flag on: 0.**

## Doubts

- "Active" means below `max_market_slots`. The census does not read per-asset lifecycle. All 117 slots decode in bounds either way.
- The resolved offsets are checked only indirectly: 0 out-of-bounds fields, reserved0 = 0, and values that match the known QA setup (lpFloor 1e6, ext 1, fee 100). There is no on-chain tag-93 transaction trace behind them.
- Possible hardening, not a bug: make the `layout` argument of `assetRiskLimitsAccountOffsetP1` required, or take market data. Its LAYOUT_V21 default gives a silent wrong offset on 117/117 live v2.2 records.
