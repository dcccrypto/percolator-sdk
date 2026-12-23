# Pyth push accounts on devnet for PYTH_SOLANA_FEEDS (22–23 Dec 2026)

Base: feat/v22-sdk-growth 01bf91c3. Read-only, public devnet RPC, 6 samples 6 min apart (00:39:01Z to 01:09:01Z, slots 536046701 to 536054209). Report only; no source change.

## Outcome

1. **`derivePythPriceUpdateAccount` (src/abi/instructions.ts:2228) returns an address that never exists.** It derives under the Pyth *Receiver* program `rec5EK…` (`PYTH_RECEIVER_PROGRAM_ID`, :2226). Shard-0 push accounts are PDAs of the Pyth *Push Oracle* program `pythWSns…`. On devnet, 0 of 26 derived addresses exist in all 6 samples. For SOL it gives `2XwzUW7588XpaYmGwmKird7hzUyhSkghtBB2YtTQ2fa6`, not `7UVimffx…`. The SDK's other helper, `derivePythPushOraclePDA` (src/solana/pda.ts:563), uses the right program and finds 18 of 26. The tests cannot catch this: test/instructions-wire-coverage.test.ts:599 and test/instructions-compat-branches.test.ts:130-135 re-derive under the same wrong program id, and test/abi.test.ts:424-447 checks input validation only. No caller of `derivePythPriceUpdateAccount` exists in the app, launch, oracle-keeper, indexer or ops repos (searched up to 6 v22/main refs each).
2. **8 of 21 SDK feed ids have no push account on devnet**: RAY, ORCA, MNGO, WIF, RENDER, TNSR, MOBILE, IOT. These are exactly the 8 ids that Hermes does not list. For 5 of them the correct Hermes id has a push account (RAY, ORCA, WIF, RENDER, TNSR). MNGO, MOBILE and IOT have no `Crypto.X/USD` feed on Hermes at all. The table fix belongs to SDK-BUG-PYTHFEEDIDSNOTINHERMES.
3. **Only SOL, BTC and ETH are crank-live** (age 18–29 s at samples 1–4 and 6, a new publish time at every sample; at sample 5, SOL and BTC show −3 s, a probe artifact explained in the footnote; these are our own pushers). USDC, USDT, JUP, PYTH, MSOL, JITOSOL and RAY(Hermes id) update about once an hour (one update in the window, at 00:39:46Z), so their age ranges from 0 to about 3,600 s, far over 60 s. BONK, JTO, W, HNT and the Hermes ids for ORCA, WIF, RENDER and TNSR are dead: no update in 30 min, last publish 35–307 days ago.
4. **The SOL/USD constant is correct.** `PYTH_SOL_USD_PUSH_FEED_V22` (src/abi/v22-spot-gate.ts:32) = `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` = `derivePythPushOraclePDA(SOL)`, but ≠ `derivePythPriceUpdateAccount(SOL)`. On chain it is owned by rec5EK…, Full verification, feed id equal. Age at the 6 samples: 28, 29, 29, 26, −3*, 18 s, so it stays within the 60 s limit (:30) every time; price ≈ 59.06–59.64, conf 5.3–6.8 bps.
5. **Markets pinned to a missing or stale account: zero.**
   - SDK v2.2 wrappers: 5NGg has 34 markets / 34 slots and 6kpg has 71 markets / 83 slots. All 117 slots have `oracle_leg_count` 0 (mode 3 AuthMark on 105, mode 0 on 12), so no feed account is pinned (markets.json; same as the 12-12 census).
   - Lean release-set FeedRelay `4DYX…` (for context; not served by this SDK): it owns 119 accounts. 117 pin exactly one of BTC `4cSM2e6r…` (113), SOL `7UVimffx…` (2) or ETH `42amVS4K…` (2). One 10,048 B account pins all three. One (`A8eZ…`) is all-zero (0 of 352 bytes non-zero, relay-unknown.out) and pins nothing. Every pinned account is crank-live. The 6 named soak markets (BTC-PERP, SOL-PERP, ETH-PERP-TIGHT, SOL-LT, BTC-PERP-B, ETH-PERP-TIGHT-B) pin the expected feed (lean-relay.json).

\* Sample 5 hit two 429 retries on getBlockTime. The clock is the block time of the slot read before the retries, so it lags the account read by about 30 s and gives −3 s. In this sample alone, `parsePythPriceUpdateV2` refused SOL and BTC with "publish time is 3s after now". This is a probe artifact, not a feed problem.

## Table

Ages are seconds at samples 1..6 against the cluster block time. "updated?" counts distinct publish times. Decode = `parsePythPriceUpdateV2` with `maxStalenessSecs` 1e9 and conf filter 0. It still refuses a publish time after now, so at sample 5 SOL and BTC fail with OracleStale "3s after now" (footnote). Every other read of the 18 existing accounts decodes OK, and all 18 are owned by rec5EK… with an equal feed id. The decode column shows sample 6. Full per-sample data: samples/sample-N.json.

| symbol | id src | feed id | SDK derive (rec5EK) | exists | push PDA (pythWSns) | exists | ages s, samples 1..6 | updated? | price | expo | conf bps | decode |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| SOL | sdk | ef0d8b6f…80b56d | 2XwzUW75… | no | 7UVimffx… | yes | 28/29/29/26/−3/18 | yes, 6 | 59.06 | −8 | 6.8 | OK |
| BTC | sdk | e62df6c8…415b43 | 3yoZTBb3… | no | 4cSM2e6r… | yes | 28/29/29/28/−3/21 | yes, 6 | 47294.9 | −8 | 7.4 | OK |
| ETH | sdk | ff61491a…fd0ace | GYwausC3… | no | 42amVS4K… | yes | 28/29/29/28/27/21 | yes, 6 | 1521.76 | −8 | 8.7 | OK |
| USDC | sdk | eaa020c6…e9c94a | 4kHU5wws… | no | Dpw1EAVr… | yes | 3558/313/673/1033/1392/1752 | hourly, 2 | 1.000 | −8 | 1.2 | OK |
| USDT | sdk | 2b89b9dc…e2e53b | EUY4dVYR… | no | HT2PLQBc… | yes | same as USDC | hourly, 2 | 0.999 | −8 | 2.0 | OK |
| BONK | sdk | 72b02121…314419 | 7uZo1XwV… | no | DBE3N8uN… | yes | 3066184 → 3067983 (35.5 d) | NO | 2.38e−6 | −10 | 7.1 | OK |
| JTO | sdk | b43660a5…947cc2 | 8ANqparU… | no | 7ajR2zA4… | yes | 88.3 d, constant | NO | 0.542 | −8 | 1.9 | OK |
| JUP | sdk | 0a0408d6…830996 | 3YGUd7Qy… | no | 7dbob1ps… | yes | same as USDC | hourly, 2 | 0.195 | −8 | 9.3 | OK |
| PYTH | sdk | 0bbf28e9…9579ff | 3wUowaxB… | no | 8vjchtMu… | yes | same as USDC | hourly, 2 | 0.0412 | −8 | 9.3 | OK |
| RAY | sdk | 91568bae…a1eab0 | Dq1mHuUJ… | no | 5cQU5ENE… | **no** | — | — | — | — | — | missing |
| RAY | hermes | 91568baa…e7987a | E7RHwKFF… | no | Hhipna3E… | yes | same as USDC | hourly, 2 | 1.219 | −8 | 3.8 | OK |
| ORCA | sdk | 37505261…d51b95 | AqffSt3M… | no | 3vMHT6g2… | **no** | — | — | — | — | — | missing |
| ORCA | hermes | 37505261…0da74c | Gvz6yyXr… | no | 4CBshVeN… | yes | 88.3 d, constant | NO | 1.641 | −8 | 2.4 | OK |
| MNGO | sdk | f9abf5eb…b81f90 | 5qWFiEc8… | no | 4PrBY2wx… | **no** | — | — | — | — | — | missing (no Hermes feed) |
| MSOL | sdk | c2289a6a…9ff2a4 | Df8B5AU7… | no | 5CKzb9j4… | yes | same as USDC | hourly, 2 | 84.59 | −8 | 31.0 | OK |
| JITOSOL | sdk | 67be9f51…019ffb | 6sXqN5cW… | no | AxaxyeDT… | yes | same as USDC | hourly, 2 | 78.23 | −8 | 8.2 | OK |
| WIF | sdk | 4ca4beec…5c4b03 | AyXVouAz… | no | G4UXrwnn… | **no** | — | — | — | — | — | missing |
| WIF | hermes | 4ca4beec…cc61fc | GB32Fc58… | no | 6B23K3tk… | yes | 35.5 d, constant | NO | 0.135 | −8 | 3.7 | OK |
| RENDER | sdk | 3573eb14…42d7c6 | 2qWSxQsA… | no | DWVH769Y… | **no** | — | — | — | — | — | missing |
| RENDER | hermes | 3d4a2bd9…49e35d | XUqtamQm… | no | HAm5DZhr… | yes | 39.1 d, constant | NO | 1.518 | −8 | 3.7 | OK |
| W | sdk | eff74464…059389 | BfRgkL2T… | no | BEMsCSQE… | yes | 300.0 d, constant | NO | 0.0198 | −8 | 22.5 | OK |
| TNSR | sdk | 05ecd459…813f3b | 6Q63Dde6… | no | A6GsCGcC… | **no** | — | — | — | — | — | missing |
| TNSR | hermes | 05ecd459…659e05 | zqGrsSmK… | no | 9TSGDwcP… | yes | 307.4 d, constant | NO | 0.0523 | −8 | 23.6 | OK |
| HNT | sdk | 649fdd7e…339756 | 4oPEmo5X… | no | 4DdmDsws… | yes | 221.9 d, constant | NO | 0.890 | −8 | 19.9 | OK |
| MOBILE | sdk | ff4c5336…36bff0 | 2Kb9CvbX… | no | 3bQ8Uwj5… | **no** | — | — | — | — | — | missing (no Hermes feed) |
| IOT | sdk | 8bdd20f0…b8c1ef | EXXkiLfR… | no | EAwiwZBe… | **no** | — | — | — | — | — | missing (no Hermes feed) |

The generated full table with every per-sample value is in table.md (`node table.mjs .`).

## Recommendations (product calls; no edit made here)

- Fix `derivePythPriceUpdateAccount` to derive under `pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT`, or make it an alias of `derivePythPushOraclePDA`. Pin the fix with a test asserting `derive(SOL) === PYTH_SOL_USD_PUSH_FEED_V22`. This needs its own SDK-BUG job because the address is exported API.
- When a market is created on a Pyth source, check that the push account exists and that its age is under the market's `max_staleness`, at least in the SDK's create helpers. On devnet today only SOL, BTC and ETH would pass a 60 s bound. The hourly group passes only with `max_staleness` ≥ 3,600 s.

## Reproduce

```
cd reports/pyth-push-accounts-devnet-1222
node build-list.mjs ../../src/oracle/price-router.ts   # feeds.json from SDK table + hermes.json (Hermes /v2/price_feeds?asset_type=crypto, fetched 00:30Z)
../../node_modules/.bin/tsx sample.ts feeds.json samples 6 360
node table.mjs . > table.md
../../node_modules/.bin/tsx markets.ts .
../../node_modules/.bin/tsx lean-relay.ts ~/leanmig/lanes/v22-devnet-soak/soak-bot/markets.json .
../../node_modules/.bin/tsx relay-unknown.ts A8eZifSVBq2qm1tUHwJq5uCyM98zxHGPQfFiq2gs2Egz hermes.json
```
