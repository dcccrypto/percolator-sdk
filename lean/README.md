# @percolator/lean

TypeScript SDK for the **rewritten Percolator Core** (`coreRules: "rewrite-v1"`), for its programs OracleAdapter, InsuranceModule and PropAmm, and for the
add-ons Launcher, FeedRelay, PushFeed and RiskController. The older Core rules are served by the SDK on the main branch, not by this one.

> Beta. Not audited. Nothing here has run on mainnet. The tests run every part against the real program builds on a local machine (LiteSVM);
> CI runs only the offline ones.

```
npm install @percolator/lean@beta @solana/web3.js@1 @solana/spl-token@0.3
```

ESM only, Node >= 20.19, browser safe (a browser bundle needs a `buffer` polyfill).

## A trade, call by call

You need the address of an RPC node and the network's manifest: one JSON file with the public addresses. It names the programs, the three price servers (`orderServers`) and, under `markets`, each market by a symbol
(`{ "COIN": { "market": "<address>", "marketId": "7" } }`); only the calls that take a symbol need that entry. `poolOrders`, `feedRelay`, `riskExit` and `riskExitFallback` are parts of `companions`.

| What | Calls |
|---|---|
| connect | `client = new LeanClient(connection, deploymentFromManifest(manifest))`, `addons = new CompanionClient(connection, companionsFromManifest(manifest))` |
| read the market and its pool | `client.getMarket(symbol)`: `address` and `market` (`markPrice`, `statusName`, ..). `pool = await addons.getRiskPool(address, client.coreKeys)`: the pool that takes the other side, or null |
| find your seat in it | `poolOrders.findSeats(connection, addons.programs.riskController, wallet)`. A seat owns a trading account (`seat.portfolio`); only your wallet can take money out of it |
| make a seat and pay in | `poolOrders.newSeatIxs(pool, { wallet, portfolio })` and behind it `client.deposit({ portfolio, depositor, sourceToken, amount })`, in one transaction that the wallet and the new account sign: `sendIxs(connection, wallet, ixs, [portfolioKey])` |
| reach the price servers | `servers = await poolOrders.OrderServers.connect(addons.deployment.orderServers, pool)`. `servers.look()`: their `prices` and the smallest order they take, `minUsd`. `servers.close()` at the end |
| open | `servers.send(connection, { wallet, key, buys, qty, worst })` |
| see it | `client.getPositions(portfolio)`, `client.getHealth(portfolio)` |
| close | the same `send` the other way round (`buys: false` for a long, `buys: true` for a short), with `reduceOnly: true`, `qty: poolOrders.ALL` and a `worst` for that side |
| take the money out | `poolOrders.seatWithdrawable(connection, seat)` says how much and, when nothing is free, why; `poolOrders.seatWithdraw(pool, { ...(await client.vaultAccounts()), wallet, portfolio, holds, dest, tokenProgram, amount })` pays it (`holds`: does the account still have a place in a market) |
| give an empty seat back | `poolOrders.closeSeat(pool, { wallet, portfolio })`. It is refused while a gain is still owed to the seat: take out what is free and come again later |

**What `worst` to sign.** To buy: `markPrice * (10_000n + ORDER_GAP) * (10_000n + costBps) / 100_000_000n`, the most you pay. To sell: `markPrice * (10_000n - ORDER_GAP) * (10_000n - costBps) / 100_000_000n`, the least you take.
`ORDER_GAP` is in `poolOrders`, `costBps` is what the pool may ask (next paragraph). A close goes at the worse one of the market's price and the servers', so count its limit from that one. An order whose limit cannot be met does not fill.
One of the servers can lie and so can a node: do not take a limit from a single one of them.

**What it costs.** `costBps = pool.riskCfg.spreadBps + pool.riskCfg.utilMaxBps` is the most that the pool may ask on top of the price, chosen by whoever made it. Show it, and the worst price, before the
user signs, and stop above what is fair. Closing what was opened with the pool pays none of it. Core's trade fee, at most `market.tradeFeeBps` of the trade's worth at the market's price, comes on top of both.

**What became of an order.** You sign 96 bytes with `worst` in them. Two of the three servers put a price to them and send one transaction. `send` says `filled: true` only for a transaction that is on the chain. After any other answer, and when it throws,
read the seat's position before you order again.

**Other orders.** Close a part with `reduceOnly: true` and a `qty`. To turn a position round, close it first.

**On a web page** the wallet signs once: `poolOrders.newSeatIxs(pool, { wallet, portfolio, key, keyEnd })` gives a key that lives in the browser the right to trade until slot `keyEnd`, never to withdraw.
Pass `servers.send` that key, `{ publicKey, sign(bytes) }` with a WebCrypto Ed25519 key. `poolOrders.setKey(pool, { wallet, place, key, keyEnd })` adds a device, and without `key` and `keyEnd` it takes the one at `place` away (the key of `newSeatIxs` is at place 0).

## Without the price servers

Nothing can be opened then, and a position can still be closed. On a user's market (`kind` "user" under "Which markets are ours") one call closes all of it:
`left = await poolOrders.leaveWithoutServers(connection, { wallet, pool, ms: 300_000, gapBps: 500n, worst, log })`.
It writes your wish to close on the chain, fills it itself at a price that the market's pushers make after that, and does so again until the position is gone.
**You can stop it at any time and start it again: it goes on from what is on the chain.**
Not for Pyth markets yet (`kind` "verified"): there it throws and sends nothing, and a close takes the single steps at the end of this section.

| Argument | What it is |
|---|---|
| `wallet` | the `Keypair` that owns the seat. It signs and pays the fees of the transactions |
| `pool` | from `addons.getRiskPool`; the one of `findSeats` does not name the accounts of the price |
| `ms` | how long it tries. Then it takes its wish back, and that takes as long as the program and the node make it wait |
| `gapBps` | how much worse than the price at that moment a wish may be filled, in bps. It is counted anew for each wish, so it is not a limit for the whole call |
| `worst` | your limit for the whole call: the least a long takes for a contract, the most a short pays. It does not hold for what the pool closes itself, nor in a market that is ending, which is left at its last price. A wish of before with a looser limit is taken back first; until the program lets that, somebody else can still fill it |
| `log` | is called with every step in words |

Only `wallet` and `pool` must be given. `ms` and `gapBps` are then the numbers above, and without `worst` there is no limit.

| Result | What it says |
|---|---|
| `out` | true: there is no position any more. What is free is in the seat, take it out with `seatWithdraw`; a gain can still be owed to it. False: look at `why`, and call it again |
| `open` | the contracts that are still open |
| `asked` | true: a wish of yours still stands on the chain and can hold up orders and withdrawals. The next call goes on with it or takes it back. After an error of the node one can also land a little later: when a withdrawal is refused, call it again |
| `why`, `code` | what it is waiting for, in words, and the number of the program's last refusal; null when it is out or there was none |

A close goes at the worse one of the market's price and the pushers'. When the pushers' is clearly the better one for you, the call first moves the market's towards it, for a part of its time.
It throws when the wallet has no seat in this pool, and when the node does not answer, at the beginning or to the end.

**When no price comes any more**, no call closes a position. After more than `maxStaleness` slots without one, `riskExit.buildExit` (below) leaves at the last price, and it ends the market for everybody. `poolOrders.leaveWithoutServers` never does that by itself; its `why` says when it is so.

A keeper, a page whose wallet is not a `Keypair`, and whoever is on a Pyth market sends the single steps: `poolOrders.askClose`, `poolOrders.settleClose`, `poolOrders.dropClose`, `poolOrders.look` and `feedRelay.crank`. On a Pyth market only a single update of the feed can fill a wish, and somebody has to bring that one to the chain. Which one it is, when the program lets each step, and what the numbers of a refusal mean, is on the program's own page:
[pool-orders.md](https://github.com/dcccrypto/percolator-lean/blob/rw/launch/companions/docs/pool-orders.md).

## Your money and your position

**Where is my money?** `poolOrders.findSeats(connection, addons.programs.riskController, wallet)` gives every seat of a wallet: `address`, `portfolio` (its trading account), `pool`, `riskCfg` (what the pool may ask). It also finds
them when the market has ended and was closed: enough for `seatWithdraw`, which needs no price server.

**A market that is ending** (`statusName` is not "Active"): open nothing there. To leave it takes no order: `riskExit.buildExit(connection, { ...pool, holderPortfolio, holderOwner })` gives the `ixs` that take a position out (`holderPortfolio`: the seat's `portfolio`, `holderOwner`: its `address`). Core refuses that for an account that has lost more than it has.
A gain can still be owed then. When everybody's position is out, the pool's too (anybody can send that: the same `riskExit.buildExit` with `holderPortfolio: pool.lpPortfolio` and `holderOwner: pool.creator`), anybody can send `client.resolveMarket({ market })`. Once `statusName` is "Resolved", `client.claimResolved({ portfolio, market })` pays it into the trading account; then `seatWithdraw`.

**How am I doing?** `client.getHealth(portfolio)` gives `equity` (what the account is worth now, the locked margin in it), `maintenanceMargin`, `free` and `state` (by Core's own line, not by `closeLine`); `client.getPositions(portfolio)` size, side and worth.
`client.getLiquidationPrice(portfolio, symbol, poolOrders.closeLine)` is the price at which a seat gets too little, or null. For what a seat pays out ask `poolOrders.seatWithdrawable`, not `client.getWithdrawable`: that one does not know the pool's own margin.

**One dex, one client.** A manifest names one dex: one vault and the markets in it. Where a network has two (users' markets in one, markets on public feeds in the other), it has two manifests, and you make one
`LeanClient` and one `CompanionClient` for each. The dex of users' markets is closed (`(await client.getDex()).closed`): only pools and their seats have trading accounts there, and
`client.createPortfolio` and `client.takeover` throw there before anything is sent.

**Older pools** (`riskCfg.version` 7) take the order as a transaction: `riskExit.priceGate` (is it open, and what may it ask), `riskExit.buildTrade`, `riskExit.buildExit`, and `riskExitFallback.exitWithSplitFallback`, which goes on in parts when the whole is refused. `priceGate` and `buildTrade` throw for a pool of signed orders.

All money, prices and sizes are whole numbers (bigint) with six decimals. Two functions sign and send: `sendIxs` a transaction, and `send` of `OrderServers` an order.
The others that change something give back one instruction or a list of them. `sendIxs` and `signersOf(ixs)`, which names who must sign, take a list.

## What can go wrong, and how you see it

- **An order is refused.** `send` gives `{ filled: false, code }`: a word, or the program's number. `orderErrorText(code)` (in `companions`) is the sentence for the user, or null for a number that it does not know: `describeCompanionError(number)` has the name of an add-on's, `leanErrorName(number)` that of Core's.
- **Most other refusals come before anything is sent**: they throw with the reason as a sentence. Reads throw when an account is not what the manifest says, or when a node's answers do not fit together: read again.
- **The chain refuses a transaction.** `sendIxs` throws the node's error `e`. `customErrorCode(e)` is the number, or null; `describeCompanionError(number)` gives the `name` that an add-on has for it, or null; `explainLeanError({}, null, e).line` says what a number of
  Core or the InsuranceModule means.
- **A position gets smaller or goes without an order of yours.** Under `poolOrders.closeLine(market)` it can be closed by anybody; `client.deposit` into the trading account adds margin. A user's market can also close or cut positions to protect its pool, and when an account on the other side goes broke, Core cuts
  positions or ends the market. So read the position before each order, and close with `reduceOnly: true` and `qty: poolOrders.ALL`: that never turns it round.
- **A position is cut down to nothing** (`getPositions`: `closeSize` 0). No order can close it; `riskExit.buildExit` clears it away.
- **A close can be refused, or close only a part.** The `code` says what was in the way this time. Do not promise that everybody can close everything at any time. The known limits stand on the program's page.
- **An exit can end a market.** When nobody has priced it for more than `maxStaleness` slots, `riskExit.buildExit` can wind the market down, for everybody: its `steps` contain `windDown` then. Say so before the user signs.
- **A node can be behind.** After `sendIxs`, and after a fill that `send` reports, nothing that this package reads over the same connection is older than that transaction. For a transaction that was sent another way (a wallet that sends by
  itself), call `noOlderThan(connection, slot)` with the slot it landed in.
- **You trust your node.** One that lies can hide a fill or show you a position that is not there, so use one that you or somebody you trust runs.

## The pool behind a market

Every market of the Launcher that is active has a `buffer` pool. It pays first when a loser cannot, and can get a part of the fees. Anybody can put money in and
can lose it.

```js
// Puts 5 USDC into the pool behind a market and asks for it back. `client` is a LeanClient.
import { Keypair } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { readSlotMs, sendIxs, slotsToText } from "@percolator/lean";

export async function stake(connection, client, wallet, symbol, log = console.log) {
  const owner = wallet.publicKey, usdc = getAssociatedTokenAddressSync(client.deployment.quoteMint, owner), send = (ixs, ...signers) => sendIxs(connection, wallet, ixs, signers);
  const { address: market } = await client.getMarket(symbol);

  // what it gives now ({ shares, minShares, worth, withdrawDelaySlots, .. }), and the same order signed. The receipt is a new account that signs once
  const quote = await client.previewPoolDeposit({ market, kind: "buffer", amount: 5_000_000n }), receipt = Keypair.generate();
  await send(await client.poolDeposit({ ...quote, owner, sourceToken: usdc, receipt: receipt.publicKey }), receipt);
  log(`your receipt: ${receipt.publicKey.toBase58()}`); // keep it; client.findStakes({ owner }) finds all receipts of a wallet without it

  // out: ask, wait, take. The wait begins when you ask, and the last deposit has a waiting time of its own
  await send(await client.poolRequestWithdraw({ receipt: receipt.publicKey, owner }));
  const { worth, request, cooldownUntil, pool } = await client.getStake(receipt.publicKey), until = request.unlockSlot > cooldownUntil ? request.unlockSlot : cooldownUntil;
  log(`worth ${Number(worth) / 1e6} USDC, to be taken in ${slotsToText(until - pool.slot, await readSlotMs(connection).catch(() => 400))}`); // a node that has just begun has no samples of its slot time
  return receipt.publicKey; // then: send(await client.poolWithdraw({ receipt, owner, destToken: usdc })) (with `minPayout`, the least you take, if the pool has gained since), and poolClose({ receipt, owner }) for the rent
}
```

What is asked for can never pay more than it was worth when it was asked, and pays less after a loss. `slotsToText(slots, await readSlotMs(connection))` turns a wait into words.

## Which markets are ours

`addons.findMarketRecord(address)` reads the Launcher's records of a market (one row each) and everything they rest on. A row's `kind` is `"verified"` (a Pyth feed, checked by the program), `"user"`
(any token, priced by our own pushers; nobody has verified it, and the page has to say so), or `null` with `why`.
`null` does not always mean that it is not ours: a market on a Pyth feed has it too while its feed is silent and when it ends. So do not hide people's positions there.

## Layout

| path | what |
|---|---|
| `src/core2/` | Core and its programs: constants, errors, parsers, addresses, instruction builders, the money math in bigint; `snapshot.ts` is the one way to read accounts |
| `src/client.ts`, `pool.ts`, `deployment.ts`, `tx.ts` | `LeanClient` (reads and instruction bundles), the InsuranceModule's pools, the manifest, sending |
| `src/companions/` | the add-ons: their clients, copied unchanged from beside the programs (`PINS.json`; `pnpm vendor:check`), `public/` = the names that this package offers of them, `CompanionClient` |

A transaction lists ALL markets that a call touches, in ascending market number: `marketsOf`, `openMarketsOf`, `passedMarkets` collect them. `LeanClient` and `riskExit` do it for you.

## Tests

```
pnpm lint && pnpm build && pnpm test                      # offline
LEAN_ELF_DIR=<Core's *.so> LEAN_ADDON_ELF_DIR=<the add-ons' *.so> pnpm test:e2e
                                                          # pools of signed orders: LEAN_ORDERS_ELF_DIR=<add-ons' *.so with that RiskController>
pnpm release:dryrun                                       # pack, install, ESM / tsc / browser bundle smoke; never publishes
```
