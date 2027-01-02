# Changelog

All notable changes to `@percolator/lean`. Each entry names the Core revision the client is written for; `src/companions/PINS.json` names the commit of every add-on client.

## 0.2.0-beta.0 (unreleased, branch rw/core-rewrite)

Speaks only the rewritten Core (`coreRules: "rewrite-v1"`; Toly 78333d06 + percolator-lean rw/devnet-pin2) and the programs of the long-tail launch: OracleAdapter, InsuranceModule,
PropAmm, Launcher, FeedRelay, PushFeed, RiskController with the open gate. The older Core rules are on the SDK's main branch.

**Not in this package**: BetaGate, BufferTranche, PositionCustody and position NFTs, LongTailVault, the Reward module, EarnTranche, PercolatorVault, OracleAmm, keeper helpers
(`clearWorthless`), `COMPANION_OPS` and the instruction decoders. Their clients stay beside their programs. `companions.<add-on>` offers the names that `src/companions/public/` lists, no more.

**Stakes in a market's pool, as program update 1 counts them** (percolator-lean `companions/docs/buffer-end.md`). A pool with more than 1,000 shares for each atom is `closed` to deposits (508).
`PoolView.rewardAccrued`: the fees that wait; for a buffer they count when a withdrawal is asked for and when shares are given up, so `poolRequestWithdraw` works on an empty buffer while fees wait
and `poolClose` then says to ask for them (516). `quotePayout`, `poolWithdraw` and `poolClose` take `paidInFront`: what a payout (`distribute`) in front of them puts into the buffer.
`MIN_POOL_SHARES` is 2,000. In a resolved market a withdrawal request has no limit (`PoolView.resolved`). `creatorFeeAccount` makes the usual account in front of the payout also when it is there.

**The creator's part of the fees.** New: `companions.launcher.creatorFeeAccount(connection, { payer, creator, mint })`: the token account of the creator's to pass as `creatorTok` of `distribute`,
with what makes it. Use it instead of the associated account: a creator who gave that one to another key, or whose account is frozen, made `distribute` refuse (908) every time. With it
`canTakeFees` and `OTHER_FEE_ACCOUNTS`. A node that does not say the rent (silence for 5 seconds, an error, 0): the account is funded at the known price.

**A balance below nothing is refused.** `creatorFeeAccount` and `recordFirst` (behind `riskExit.orderIxs`) send an account the rent less what it holds. They now throw
("ask another node") for a balance below nothing, which would have made that transfer larger than the rent.

**Pools that take signed orders** (RiskController cfg version 8: every pool that is made from now on). New: `companions.poolOrders`: the trader's seat (`newSeatIxs`, `readSeat`, `findSeats`), the order that a
wallet or a trading key signs, `OrderServers` (`connect`, `look`, `send`: to the three price servers of `manifest.orderServers`, with the chain's answer), and what a wallet or a keeper sends
itself. `companions.orderErrorText`: errors 1040 to 1055 and the servers' words as sentences. `parseRiskCfg` reads version 8. On such a pool `riskExit.buildTrade`, `orderIxs` and `priceGate` throw,
and `buildExit` throws where it would need the program's Trade. `orderIxs` now wants the pool's parsed cfg (`riskCfg`) for every pool. Version 7 pools work as before.
`poolOrders.closeLine(market)` is the margin under which anybody may close a seat against its pool (on a user's market more than Core's maintenance margin): give it to
`getLiquidationPrice` as the third argument for the trading account of a seat. `poolOrders.seatWithdrawable(connection, seat)` is what a seat can take out now: with an open
position its margin at the pool's leverage stays in, not only Core's, else the program refuses (1025). `Seat.forced`: the pool itself closes the position, and its owner cannot take that back for `PUSH_LIFE` slots, only close by an order
of their own before, or ask for all of it too (`askClose`; controller c33). Then `Seat.askQty` is what the owner asked for, 0 if nothing.
`fundingCfg(cap)` lets the premium fade over 3,600 slots; Core also takes a decay of 0, with which one small trade sets the funding until the next one, and `fundingCfg` refuses that.
`sendIxs` asks for the outcome over HTTP, so it is right on a node without a websocket too. Every question to a node ends after 20 seconds (a list of accounts after 60), with a throw, or is asked again; `OrderServers.send` ends within about a minute.
Getting out while the price servers are away is not in this package yet. The raw calls are, and the README says what the program does with each: `askClose`, `settleClose`, `dropClose`, `look` with `feedRelay.crank`, and `riskExit.buildExit`. `closeWinner` and `closeUnder` are a keeper's; the program's own page has the rules.
`orderErrorText` reads its two tables by their own keys only.
`closeStep` and `endWait` of earlier builds of this branch are gone. The README names the calls of a trade one by one; a program that runs them all is not part of this package yet.

**A resolved market pays a withdrawal request in full.** In a resolved market the limit of a withdrawal request does not count: `quotePayout` gives the shares their full part of `cash`, and `PoolView.resolved` says so. While the market runs or winds down, the limit counts as before.

**Controller and FeedRelay c40** (percolator-lean#103). `feedRelay.crank` takes `pool` (`{ cfg, lpPortfolio }`, any pool of `getRiskPool` fits): in a user market with positions the relay refuses a crank without it (984, `noPool`); the relays
of before take it too, so always pass it. The market's price goes to the pushers' price at its own speed: only a new agreement of theirs pays for a move, once (`feedRelay.paceRoom(cfg, mark, feed, slot)`: 0 says that a crank does not move it; an old market needs one all the same), and waits while the pool has lost too much (`poolOrders.markWaits`), until the seats that win against the pool are closed. A relay root holds 55 sources (`ROOT_MAX`), not 56.
Put `poolOrders.look(pool)` right before every `crank` of such a market, in the same transaction: when Core has cut the pool's position, the price waits both ways until somebody has looked (`needsLook`), so that the loss is not forgotten. `position` of `lossBook` is `contractsOf(units, oi, raw)`, rounded down.
`closeWinner` and `settleClose` with nothing to do land and change nothing (1042, 1052 and 1055 before):
read the seat, not the transaction. The pool's own close waits for nothing and takes a price of up to 150 slots. The switch in place: PushFeed, every feed posts once, RiskController, FeedRelay, then its `SetControl`, once, by the registrar.

**Fees in four parts** (Launcher of percolator-lean#101). `launcher.distribute` pays a market's fees: 13 accounts for a record of three parts, and `liquidity: { cfg, portfolio }` for one with `liquidityBps` above 0 (`portfolio` once the pool is there). `launcher.feeParts`
says who gets what, for both kinds; `launcher.isOurBufferPool` whether the loss buffer is this market's own. `parseMarketRecord` and `parseLauncherCfg` read the new words, 0 in what an older Launcher wrote. `MarketRecord` and cfg keep their sizes.

**A second launcher cfg** (`singletons.launcherCfgBuffer`, optional): markets launched under it send the creator's share of the fees to the market's loss buffer. `companionsFromManifest` takes it by its exact
name into `launcherCfgs`; without it nothing changes.

**Closed dex** (Core with byte 7 of the dex). Pools of users' markets are made in a dex in which only the RiskController opens trading accounts: pools and seats. `Dex.closed` says so; `createPortfolio` and
`takeover` throw there with the reason. A manifest and a `LeanClient` stand for one dex: a network with two has two manifests.

**Reading**
- One way to read: `readTogether` (accounts and the clock out of one call) and `readSnapshot` (portfolios with all of their markets). Every account is checked for its program, size,
  marker, dex and market number before its bytes mean anything; answers that contradict each other are read again and then refused.
- `getMarkets` leaves out a market that is closed (any stranger can close an empty one with an old price) or was made again at its address, whatever lies there now; `getMarkets((symbol, why) => ..)`
  is told which. `getMarket(symbol)` throws for it. One odd account never stops a list (`findStakes` too).
- `deploymentFromManifest`: `propAmm` is optional; `rewardModule` and `rewardCfg` are gone. New: `companionsFromManifest`.
- `CompanionClient.findMarketRecord`: each row has `kind` (`"verified"`, `"user"` or null) and `why`; user markets bring their feed. `getRiskPool(market, client.coreKeys)`: all accounts that an
  order against the pool names, from the market's address alone. `readRiskCfg` takes the Core and dex, and gives null for the cfg of an earlier market at the address.

- After `sendIxs`, what is read over the same connection is never older than that transaction, whichever node answers. For a transaction that was sent another way, tell it the slot:
  `noOlderThan(connection, slot)`. More than 99 markets (`getMarkets`), `getRiskPool`, `findStakes` and `findMarketRecord` are several reads, so not of one moment; the builders read again.
- `marketsFor` is gone: `snapshot([portfolio])` gives a portfolio, its markets and the slot of one moment.
- `realizeFlatLegs` is now `client.realizeFlat({ portfolio })`.

**Trading**
- `openPosition` works the order out as the program would and throws when it would be refused; `previewTrade().result` says the same. `withdraw` throws above what is free now, `liquidate` on a healthy
  account. `riskExit.buildExit` is the way out of a Launcher market. `closePosition` (against the PropAmm) throws when the maker takes no orders, the price is too old, or the order is too small or too large for one fill.
- Every order names its worst price. `riskExit.buildTrade` / `orderIxs` throw without `limitPx` (`riskController.NO_LIMIT` = any price); a `limitPrice` of 0 throws; `propAmmUpdate` wants `paused`.
  `openPosition({ ...preview, taker })` signs what was shown. Without a limit it is 1 % from the maker's price, for a close too: `1n` (long) or `MAX_PRICE` (short) closes at any price.
- An order for more than the maker fills in one transaction throws, unless `partial` is set. An order that does not fit into a transaction throws and says what to do (`refresh: false`).
- **Open gate**: an order that can open brings the price check, so the pool keys need `feedProof`; `riskExit.priceGate(conn, pool, order)` says before whether the pool is open at this price and under the market's cap (it does not judge the pool's size or the trader's money), with a text for the
  user, and `maxCostBps`, the most that the pool may ask on top of the mark: a `limitPx` has to leave room for it. It also says no in a market that is ending (`ended`) or whose mark is too old
  (`asleep`). `orderIxs` takes the parsed market (`m`) and the account at the record's address (`rec`, null = none). A close that the record covers goes without the check, at any age of the price.
- `buildExit` sells first what the holder's record covers, at the mark; `rest` above 0 = send it, then call again. On an old price as much of it as the pool can close still goes; only when
  nothing can go at the mark does a whole exit wind the market down. It names another market
  whose old price is in the way, and winds that one down only when told (`windDownOthers`). `exitWithSplitFallback` waits until the node shows an order that landed, and says why it stopped. It tries smaller
  pieces after 107, 108, 1031 and 1035. It ends no market unless called with `windDown: true` (`stop: "needs-wind-down"`), so its `build` has to return the `steps` too.
- `closePortfolio` is async and takes what is left out in the same transaction (`destToken`): anybody can pay a little into an account to keep it from closing.

**Pools of the InsuranceModule**: `getPool`, `getStake`, `findStakes`, `previewPoolDeposit`, `poolDeposit`, `poolRequestWithdraw`, `poolCancelRequest`, `poolWithdraw`, `poolClose`. The pool's address
comes from the market or the receipt, never from outside. A quote names the pool's waiting times; `poolDeposit({ ...quote, .. })` throws when they have become longer. Each throws with the reason (and the slots that are left) when the program would refuse. A deposit that would be worth
less than was put in, and a payout below the worth of the shares (insurance that is lent out, a gain after the request), throw unless the caller names the smaller sum. `findStakes({ owner })` also
finds receipts of a market that is gone.

**Numbers**: what does not fit its field throws, in every encoder. `slotsToText(slots, msPerSlot)` has no built-in slot time; `readSlotMs` asks the node. `liquidationPrice` is null in a market that takes no
prices any more and searches up to the highest price. In a resolved market a gain counts as what ClaimResolved pays for it. Errors are named from the table of the program that failed; the
PropAmm and the InsuranceModule use Core's numbers too.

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
