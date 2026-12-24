# Changelog

All notable changes to `@percolator/lean`. Each entry names the Core revision the client is written for; `src/companions/PINS.json` names the commit of every add-on client.

## 0.2.0-beta.0 (unreleased, branch rw/core-rewrite)

- Speaks only the rewritten Core (`coreRules: "rewrite-v1"`; Toly 78333d06 + percolator-lean rw/devnet-pin2). The vendored percolator-cli client and the older Core rules are gone from this branch.
- New core layer `src/core2/`; `LeanClient` rebuilt on it; add-on clients for launcher, BetaGate, feed relay, risk controller, custody, buffer tranche and LongTailVault. EarnTranche, PercolatorVault and OracleAmm are gone.
- No protection is left open by leaving an argument out:
  - `riskController.trade`, `riskExit.orderIxs` / `buildTrade`: an order that is not reduce-only throws without `limitPx`. `riskController.NO_LIMIT` says "take any price". `0n` is refused. Reduce-only orders and `buildExit` need none.
  - `insDeposit`: `minShares` is required (`0n` = any). `insWithdraw` / `poolWithdraw`: `minPayout` below 1 throws (the program refuses 0).
  - `openPosition` / `closePosition` / `previewTrade`: a `limitPrice` of 0 or less throws (a sell limit of 0 took any price). Without one the limit is 1 % from the maker's price, for a close too: it can be refused in a fast market; `limitPrice` 1n (long) or `MAX_PRICE` (short) closes at any price. `propAmmUpdate`: `paused` is required.
  - Not covered, because the programs take no such number: a LongTailVault deposit has no least number of shares and its redemption no least payout; a tranche exit has no least payout.
- `riskExit.buildExit`: on a price that is too old, a part that the pool cannot close by itself throws; only a whole exit winds the market down. `exitWithSplitFallback` takes `worthQty`, for sides that a liquidation has cut.
- `riskExit.buildExit`, two limits of the program: a position that was opened between two traders, not against the pool, is refused (1031), at any size, while its close would make the pool's own position larger. It goes through when the pool holds the other side, or with another trader. No money is lost by the refusal. In a market that winds down every exit is a whole one: a part you ask for closes everything.
- Position NFT, a sale: `inspectSaleOffer` needs `trustedOracleAuths`. Without the list it called a position in a market whose price the seller sets with a second key a good buy. New: `trustedMarketAuths(conn, percolator, markets)` reads the list from the markets of your manifest.
- RiskController: a stranger who sends lamports to the address of a holder's TakerRec no longer stops his exit, his first order or `clearWorthless` (1032). `buildTrade` and `buildExit` make the record first (`ExitStep` has a new `op: "record"`; the holder pays at most its rent, 0.0015 SOL). Who calls `orderIxs` himself passes `rec`, the account at `deriveTakerRec`.
- `LeanClient`: a trade in a market that was closed and made again at the manifest's address throws; so does a portfolio, market or dex that is not an account of this deployment's Core and dex. `portfolioHealth`: in a resolved market a gain counts as what ClaimResolved pays for it, no longer in full.
- `longTailVault.lpExitHeadroom` has a new form, `({ vault, rcfg, market, lp, slot }) -> { junior, redeem }`. It now counts the RiskController's LP lock, the vault's floor and smallest junior, the LP's margin and Core's own withdrawal rule; the old one could show more than the program pays.

## Before the rewrite

- EarnTranche v11 (`coreRules: "portfolio-v1"`, vault without a withdraw delay): no batches. `TrancheView.direct`, ticket status `set-aside`, `TicketRow.direct` (how much can be collected now, `maxShares` in tranche shares), `directCollect` / `directPayout`; no cover check at request; deposits only at the start of a round (1100). Settled batches are final after a week (was a day); `slotsToText` shows days from 48 h; error 1117 `noBatch`. A direct withdrawal pays the class value on the vault's paid capital; profit the vault was not paid yet is not part of it. `leg-v1` is unchanged.
- Earn, owners who never collect: `TrancheView.launch.payFirst` / `.reason`, `overdue`, `readOpenTickets`, `planPayOwners`, `planSettleQueue`. A batch that somebody else settled no longer blocks the next one: whoever goes on pays its owners first. `closable` is also true while a settle is not on record yet.
- Earn, closing a batch whose owners stay away: `payUntilClosable` says whom to pay, largest first and none more than needed. Paying everybody in one transaction could be refused for ever when a tiny withdrawal was last. It splits the class groups at every payment as the program does, so the `row.pvShares` it returns are exact in that order.
- Earn, a wallet that gave its share or USDC account away, or whose account is frozen: `UserEarn.into` / `readOwnAccounts().into` name where it is paid instead, and `planCancelExit`, `planCompleteExit`, `planCollectSettled` take `into` and `shareRent`. Such a ticket is no longer `blocked`.
- `exitRefusal` refuses a request that would lose more than 1 % and a cent because the vault pays in whole shares.
- Earn, all token accounts of the wallet: `readWalletTokens`, `readOwnAccounts` and `readUserEarn` return totals over every account of the wallet plus `accounts`; `planEarnDeposit` and `planRequestExit` take `from` and bring the amount together (at most 7 accounts, `reachOf`).
- Earn deposits: `depositOutcome` and `minSharesNow` are the program's own numbers (vault shares are whole, a queued batch has a fixed price); `depositRefusal` uses them. A closed trade whose gain is not paid yet counts as an open one (1114).
- Earn: `launch.ticketsWaiting` is false when a batch would take none of the waiting higher-risk shares and that is already on record; `launch.reason` says so.
- EarnTranche v8: client re-vendored (`--only earnTranche`, error 1116), `coreRules` on `EarnPins` (under `portfolio-v1` a vault with a withdraw delay takes no deposit), `planCompleteExit` takes `minOut` / `maxShares`, `TicketRow` gains `pvShares` / `closableEmpty` / `collectBySlot` and status `next-batch`, `readUnplacedTickets` / `planMaterialize`, `planCompleteExit` always makes the owner's quote account first (idempotent), `depositRefusal` refuses when share rounding would cost more than 1 %, `closable` and `launch.ticketsWaiting` follow uncollected tickets.

- Works on today's devnet programs and the upgraded ones: vault 304 or 320 B, RewardCfg 400 or 408 B, insurance Deposit always 17 bytes, AMM-exit op 7 vault writable, `pvSettleMaturedWithdraw` (op 9), `insForfeit` (op 6), insurance 515/516 and events 57/65/66 named, `coreRules`, `PROGRAM_SETS` / `programSetOf` (src/program-sets.ts). The vendored prize monitor (`prize-monitor.ts`) reads 400 B only: it is not supported on `portfolio-v1` programs.

## 0.1.0-beta.0 (unreleased)

- `classifyRiskCfgs` / `surveyRiskCfgs`: on a market with no launcher record, only a cfg listed by the deployment (`trusted`, the manifest's `risk.cfgs`) is selectable; status `untrusted` when none is. Before, a single cfg was selected as "unverified", which a stranger can create on an RC build without the InitRisk creator gate (audit B-1).
- First publishable beta of the Lean client (Toly's `percolator-cli` `src/lean` vendored byte-identical, plus the companion client layer).
- Core: percolator-lean a653dcf + lean-svm 24dcb46. Companions: percolator-lean 6d01bec8 (see `vendor/companions/UPSTREAM.json` for the file hashes).
- Behaviour change (audit A-2): `LeanClient.vaultDeposit`, `poolDeposit` and `poolWithdraw` no longer default to no slippage floor. With `minSharesOut` / `minShares` / `minPayout` omitted they derive one from the vault / pool state (less `maxSlippageBps`, default 100) and throw when the state cannot price the call (shares but no value, a delay pool without a pending request). Pass `0n` for the old no-floor behaviour. New exports: `defaultMinSharesOut`, `defaultPoolMinShares`, `defaultPoolMinPayout`, `DEFAULT_MAX_SLIPPAGE_BPS`.
- Status: beta, devnet-proven only. Not audited for mainnet. No mainnet program ids are shipped.
