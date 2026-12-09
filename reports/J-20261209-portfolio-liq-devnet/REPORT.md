# SDK-REPORT-PORTFOLIOLIQDEVNETCALLERS: computePortfolioLiqPrice on live devnet v2.2 portfolios

SDK feat/v22-sdk-growth 6ab989c4, `src/math/portfolio-liq.ts`. Read-only devnet snapshot: 2026-12-09T22:09Z, slot 531,328,614.
I used `getProgramAccounts` with a memcmp on magic + VERSION 19 + kind (1 = market, 2 = portfolio). Nothing was sent.

## Outcome

- **Portfolios read: 291.** 211 are on 6kpg (the SDK's PROGRAM_IDS_DEVNET_V22) and 80 are on 5NGg (the active wrapper, prog 30081c90).
  - `parsePortfolioV17` decodes 80 of them.
  - It refuses all 211 6kpg accounts with `DISCRIMINATOR_MISMATCH`. Those accounts are 10,603 B with disc 19, from before engine #299. I decoded them with a fallback that uses the same body offsets and leg stride 217.
- **Open (a non-zero leg): 45** (22 on 6kpg, 23 on 5NGg). The other 246 are flat. Two books hold several assets (6w14…, GV86…, 4 legs on the cap-5 market 2xhs…).
- **Liq price ≠ 0: 34 of 45** with the default mapping (no `rawTargetPrice`, so lag is zero). The other 11 are long books with more capital than the position can lose (no crossing; the grid scan agrees).
- **±1 tick flip check: 34/34 pass, 0 fail.** At `liqPriceDown`/`liqPriceUp` the account is safe, and at ∓1/±1 it is liquidatable under `portfolioHealthAtPrice`.
- **Independent scan:** I scanned the same predicate on a ~4k-point geometric grid plus ±100% of the mark in 2,000 steps, then bisected every sign change. **45/45 agree** with the SDK crossing set. **Worst miss: 0 bps.**
- **With the on-chain raw oracle target passed as `rawTargetPrice`** (the "lag" mapping):
  - Liq price exists for 42, the flip check passes 42/42, and 3 books are liquidatable at every price.
  - 3 scan disagreements come from a non-monotone predicate near the boundary. `equity − maint` flips between 0 and −1 over 8–16 ticks because the ceil in the lag term meets the floor in PnL. **Worst miss: 0.0003 bps** (4hUy…sYKR: SDK 210,528,211 vs first boundary 210,528,203).
  - **11 of 42 books get a liq price on their profit side** (longs liquidated on a rise). See finding 1.
- **Search cost:** at most 9 ms per book.

## Findings (no product change made)

1. **Lag penalty held fixed moves liquidation onto the wrong side** (`portfolio-liq.ts:254`, `raw = leg.rawTargetPrice ?? P`).
   - When a caller passes the on-chain raw target for the solved asset, it stays fixed while the trial P moves. For a long, the lag `q·(P − raw)` then grows 1:1 with the PnL gain, so every long gets an up-crossing.
   - Example, 5NGg 3MXX…5adM: long q=10, mark 1.00, capital 30. Liq price = **30.00 (up)**. With zero lag it has no crossing.
   - Affected: 11/42 books (8Dov, AJiE, GZQj, 3MXX, 425N, 9J5f, 9Jgx, Ctfk, Czaa, FKsi, GCmN).
   - Fix idea for SDK-BUG-PORTFOLIOLIQSAFEGAP: hold the lag delta `(eff − raw)` fixed, or apply the lag only at the current mark.
2. **The zero-lag default misses books the engine has flagged.**
   - 6kpg 9fAC…otfM and EWVG…tyKB (market FRVP…, raw 31.00 vs effective 39.744) are the only legs with `bandLiqPending = 1`.
   - The SDK health with zero lag says they are safe: equity 94.7 vs maint 11.2, liq 32.12.
   - With the lag at the current mark they are liquidatable (maint 109.5). The lag term matters at the mark and is wrong away from it (finding 1).
3. **Already-liquidatable is not flagged when a safe price exists.**
   - 6kpg 9izw…gMWw: long, liquidatable at mark 10.773. It returns `liqPriceDown` = 11.1321, above the mark, and `alreadyLiquidatableAt` is unset (it is set only when no price is safe).
   - A UI showing `liqPrice` would print a long's liq price above the mark with no warning. Its `bandLiqPending` is 0.
4. **6kpg portfolios do not decode with the SDK** (disc 19 vs the expected 20). This is already known; see the devnet-6kpg-portfolios-disc19 memory.

Example accounts (default mapping):

| account | side | mark | SDK liq | flip | scan | miss |
|---|---|---|---|---|---|---|
| 6kpg NGZP…xYiu | long | 31.1984 | 31.038223 (down) | pass | 31.038223 | 0 bps |
| 5NGg 61pU…KNED | long | 56.505044 | 53.963039 (down; up 96.329796) | pass | same 2 | 0 bps |
| 6kpg 3CZ7…Fctd | short | 78.654416 | 191.421256 (up) | pass | 191.421256 | 0 bps |

## Who displays it (percolator-launch origin/feat/v22-app 6a077c4a, read-only git grep)

**No app caller.** `computePortfolioLiqPrice`, `portfolioHealthAtPrice`, `liqPriceDown`/`liqPriceUp` and `portfolio-liq` have 0 hits. Traders see the app's own isolated, single-leg formula:

- `app/lib/liquidation-risk.ts:39` `computeEngineLiqPrice`. It is re-exported as `computeLiqPrice` in `app/lib/trading.ts:14-27`, explicitly "NOT the SDK's".
- Computed at:
  - `app/lib/position-pnl.ts:342` (into `liquidationPriceE6`, then `app/hooks/usePortfolio.ts:615,909`)
  - `app/hooks/useLiqPrice.ts:14`
  - `app/components/trade/OrderTicket.tsx:1106,1109`
  - `app/components/trade/AccountsCard.tsx:61`
  - `app/lib/liquidation-risk.ts:75,76,95`
- Displayed via `describeLiqPrice`/`LiqPriceValue` at:
  - `app/components/dashboard/PositionSummary.tsx:80,191`
  - `app/components/portfolio/PortfolioPositionsView.tsx:312,556`
  - `app/components/portfolio/LiquidationRiskItem.tsx:72,112`
  - `app/app/trader/[wallet]/page.tsx:225`
  - `app/components/layout/ClosedPositionNotice.tsx:30`
  - `app/components/trade/AccountsCard.tsx:93,236`
  - `app/components/trade/OrderTicket.tsx:1114,1129,2724`
  - `app/components/trade/TradingChart.tsx:201` (the chart line)

The app formula, run on the same 43 single-asset books (entry = mark, capital + pnl − |fee|), matches the SDK zero-lag price to within 1 tick (worst 0.0002 bps; the two use different safe/unsafe-side conventions). It ignores lag, `min_nonzero_mm_req` and multi-asset books. So the app shows the zero-lag price and has the finding 2 blind spot (9fAC, EWVG).

## Mapping and doubts

- The engine stores no entry price. I used entry = mark = `effective_price`, put settled `header.pnl` in `pendingKf`, and used fee credits as-is.
- q is the effective size, `basis_pos_q · A_side / a_basis` (6 legs were A-scaled).
- mm and `min_nonzero_mm_req` come from V16ConfigAccount +54/+6.
- Solved asset = the largest-notional leg.
- Unsettled K/F since the last touch and `source_credit_state` haircuts are not replayed.
- The "engine check" is the SDK health function (as the goal specifies) plus the on-chain `bandLiqPending` flag. No engine run.

Harness: `fetch.mts` (RPC dump), `analyze.mts` (MAP=nolag|lag), `ticks.mts`, `appcmp.mts`; outputs in `out/`. Rerun:
`SDK_DIR=<sdk@6ab989c4> PERCOLATOR_RPC_URL=https://api.devnet.solana.com npx tsx fetch.mts out && for m in nolag lag; do MAP=$m npx tsx analyze.mts out; done; npx tsx ticks.mts; npx tsx appcmp.mts`
