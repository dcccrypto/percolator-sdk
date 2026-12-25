# @percolator/lean

TypeScript SDK for the **rewritten Percolator Core** (`coreRules: "rewrite-v1"`), for its programs OracleAdapter, InsuranceModule and PropAmm, and for the
add-ons Launcher, FeedRelay, PushFeed and RiskController. The older Core rules are served by the SDK on the main branch, not by this one.

> Beta. Not audited. Nothing here has run on mainnet. The tests run every part against the real program builds on a local machine (LiteSVM);
> CI runs only the offline ones.

```
npm install @percolator/lean@beta @solana/web3.js@1 @solana/spl-token@0.3
```

ESM only, Node >= 20.19, browser safe (a browser bundle needs a `buffer` polyfill).

## From nothing to a closed trade

You need: the address of an RPC node, the network's manifest (one JSON file with the public addresses), and a wallet file with some SOL and 100 of the
network's USDC. The manifest names the programs and, under `markets`, each market by a symbol (`{ "COIN": { "market": "<address>", "marketId": "7" } }`); only the
calls that take a symbol need that entry, `getRiskPool`, `priceGate`, `buildTrade`, `buildExit` and the pool calls take a market's address. This is `examples/quickstart.mjs`; run it with `node quickstart.mjs <rpc url> <manifest.json> <wallet.json> [symbol] [trading account]`.

```js
// node quickstart.mjs <rpc url> <manifest.json> <wallet.json> [symbol] [trading account]
// Reads a market, puts 100 USDC in, buys for about 20, closes, and takes the money out again. The wallet needs some SOL for fees and 100 of the network's USDC.
// If it stops half way, it says why and which trading account the money is in. Run it again with that address at the end: it closes what is open and takes the money out.
import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { CompanionClient, LeanClient, companions, companionsFromManifest, customErrorCode, deploymentFromManifest, explainLeanError, sendIxs } from "@percolator/lean";

const { riskExit, riskController, describeCompanionError } = companions;
// What a pool may ask on top of the price is chosen by whoever made the pool. Above 5 % this program does not trade
const MAX_COST_BPS = 500n;
/** a refusal of the chain in words: a number of an add-on, or of Core */
const why = (e) => {
  const code = customErrorCode(e), name = code === null ? null : describeCompanionError(code)?.name;
  return code === null ? e.message : name ? `refused: ${name} (${code})` : explainLeanError({}, null, e).line;
};

export async function quickstart(connection, manifest, wallet, symbol, log = console.log, account = null) {
  const me = wallet.publicKey, send = (ixs, ...signers) => sendIxs(connection, wallet, ixs, signers), usd = (x) => Number(x) / 1e6;

  // connect: which programs and accounts there are comes from the manifest
  const client = new LeanClient(connection, deploymentFromManifest(manifest)), usdc = getAssociatedTokenAddressSync(client.deployment.quoteMint, me);
  const addons = new CompanionClient(connection, companionsFromManifest(manifest));

  // read a market, and the pool that takes the other side of every trade in it
  const { address, market } = await client.getMarket(symbol);
  const pool = await addons.getRiskPool(address, client.coreKeys);
  if (!pool) throw new Error(`${symbol} has no pool`);
  log(`${symbol}: price ${usd(market.markPrice)}, open interest ${usd(market.oiLong)} contracts`);

  // an order for about 20 USDC. The worst price taken is the price of now, what the pool may ask on top of it, and 1 % for a price that moves
  const newOrder = async () => {
    const gate = await riskExit.priceGate(connection, pool), percent = Number(gate.maxCostBps) / 100;
    if (gate.refusal) throw new Error(gate.text); // for example: the price is catching up, try again in a few seconds
    if (gate.maxCostBps > MAX_COST_BPS) throw new Error(`this pool may ask up to ${percent} % on top of the price: too much`);
    const qty = (20_000_000n * 1_000_000n) / gate.mark, limitPx = (gate.mark * (10_000n + gate.maxCostBps + 100n)) / 10_000n + 1n; // 1 USDC, 1 contract and a price of 1 are all 1_000_000n
    log(`buying ${usd(qty)} contracts at ${usd(gate.mark)}: the pool asks at most ${percent} % on top, the worst price taken is ${usd(limitPx)}`);
    return { buys: true, qty, limitPx };
  };

  let refused = null; // why the order was not filled
  if (!account) {
    let order = await newOrder(); // before any money moves

    // an account for trading, and money in it
    const fresh = Keypair.generate();
    await send([
      ...(await client.createPortfolio({ owner: me, portfolio: fresh.publicKey })),
      ...(await client.deposit({ portfolio: fresh.publicKey, depositor: me, sourceToken: usdc, amount: 100_000_000n })),
    ], fresh);
    account = fresh.publicKey;
    log(`your trading account: ${account.toBase58()}, with 100 USDC in it`); // client.findPortfolios({ owner: me }) finds it again

    // open. Refused because the price moved past the limit = nothing was bought: look at the price again, twice at most
    for (let tries = 3; tries > 0; tries--) try {
      order ??= await newOrder();
      await send(await riskExit.buildTrade(connection, { ...pool, takerPortfolio: account, takerOwner: me, ...order }));
      refused = null;
      break;
    } catch (e) {
      refused = e; order = null;
      if (customErrorCode(e) !== riskController.RERR.limitPrice) break;
    }
  }

  let amount;
  try {
    const position = (await client.getPositions(account)).find((p) => p.market.equals(address));
    if (position) log(`open: ${position.side} ${usd(position.size)} contracts, worth ${usd(position.notional)}`);

    // close all of it. `rest` above 0 = one more order is needed for what did not go in this one
    for (let rest = 1n; rest > 0n; ) {
      const exit = await riskExit.buildExit(connection, { ...pool, holderPortfolio: account, holderOwner: me });
      if (exit.steps.some((step) => step.op === "windDown")) throw new Error("the price is too old: closing now would end this market for everybody. Wait for a new price");
      if (exit.ixs.length) await send(exit.ixs);
      rest = exit.rest;
    }

    // take out all that is free now. A gain is paid out of what the losing side has paid in, so a part of it can come later
    ({ amount } = await client.getWithdrawable(account));
    await send(await client.withdraw({ portfolio: account, owner: me, destToken: usdc }));
    log(`${usd(amount)} USDC back in the wallet`);
  } catch (e) {
    throw new Error(`${why(e)}. Your money is in the trading account ${account.toBase58()}: run this program again with that address at the end`, { cause: e });
  }
  if (refused) throw new Error(`the order was not filled, and the money is back in the wallet: ${why(refused)}`, { cause: refused });
  return { account, amount };
}

if (process.argv[1]?.endsWith("quickstart.mjs")) {
  const [rpc, manifest, wallet, symbol, account] = process.argv.slice(2), json = (f) => JSON.parse(readFileSync(f, "utf8")), m = json(manifest);
  await quickstart(new Connection(rpc, "confirmed"), m, Keypair.fromSecretKey(Uint8Array.from(json(wallet))), symbol ?? Object.keys(m.markets)[0], console.log, account ? new PublicKey(account) : null);
}
```

**What it costs.** `gate.maxCostBps` is chosen by whoever made the pool, up to most of the order. Show it, and the worst price, before the user signs, and stop above what is fair.

**Other orders.** Sell short with `buys: false`; `limitPx` is then the least you take: `gate.mark * (10_000n - gate.maxCostBps - 100n) / 10_000n`. Close a part with
`buildExit(connection, keys, qty)`. Closing a short is a purchase, so there `limitPx` is the most you pay. To turn a position round, close it with
`buildExit` first: in one order the closing part, which is free by itself, pays the pool's spread too.

All money, prices and sizes are whole numbers (bigint) with six decimals. Nothing here signs or sends except `sendIxs`: every other function gives back
instructions, and `signersOf(ixs)` names who must sign them.

**Pools that take signed orders.** A pool whose `riskCfg.version` is 8 (`getRiskPool`) has no `buildTrade`: each trader has a seat, a key in the browser signs the order and price servers
send it. `companions.poolOrders` has the seat, the order's bytes, and what the wallet sends itself (open, key, withdraw, close, and `askClose` when the servers are away);
`companions.orderErrorText` says what a refusal means. The program's Trade, and so the example above, is for version 7 pools.

## What can go wrong, and how you see it

- **Most refusals come before anything is sent.** Trades against the PropAmm, deposits, withdrawals and exits are worked out as the program would, from what the node shows now, and throw with the
  reason as a sentence. For an order against a pool `priceGate` knows the price, the state of the market and its cap; whether the pool is large enough (1024, 1025, 1031, 1035) and your money
  suffices (107, 108) is said by the simulation in `sendIxs`, before anything lands. Reads throw when an account is not what the manifest says, or when a node's answers do not fit together: read again.
- **The chain refuses**, because something changed until the block. `sendIxs` throws the node's error; `customErrorCode(e)` is the number, `explainLeanError` says what a number of Core or the
  InsuranceModule means, `describeCompanionError` names one of the other add-ons.
- **The price moves between your click and the block.** Every order that opens names its worst price, and `buildTrade` throws without one (`gate.maxCostBps` = what the pool may ask on top of the
  mark). `buildExit` takes `limitPx` too, for every order of the exit; without it a part that was not opened with the pool closes at any price. For trades against the PropAmm, sign what was shown:
  `openPosition({ ...preview, taker })`. A pool deposit and withdrawal name the least they accept in the same way.
- **New positions are shut for a moment.** The pool takes them only while the market's price is young and close to the public one (errors 1034 and 106). `priceGate` says so before, with a text for the
  user. None of these states stops a close of what was opened with the pool.
- **A whole position can be too much at once.** After a large move the pool may lack the money to take all of it back (errors 107, 108, 1031, 1035). `riskExitFallback.exitWithSplitFallback`
  closes in pieces and says what stays; it never ends a market unless called with `windDown: true` (it stops with `"needs-wind-down"`). So do not promise that everybody can close everything at any time.
- **An exit can end a market.** When the price is too old, what was opened with the pool still leaves at the mark, as much as the pool can close. For the rest `buildExit` winds the market
  down, for everybody: `steps` contains `windDown`. Say so before the user signs.
- **A node can be behind.** After `sendIxs`, nothing that is read over the same connection is older than that transaction. For a transaction that was sent another way (a wallet that sends by
  itself), call `noOlderThan(connection, slot)` with the slot it landed in.

## The pool behind a market

Every market of the Launcher has a `buffer` pool. It pays first when a loser cannot, and gets a part of the fees once at least $1 (1,000,000 shares) is in it. Anybody can put money in and
can lose it.

```js
// Puts 5 USDC into the pool behind a market and asks for it back. Called with what quickstart.mjs sets up: the connection, the client and the wallet.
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
  log(`worth ${Number(worth) / 1e6} USDC, to be taken in ${slotsToText(until - pool.slot, await readSlotMs(connection))}`);
  return receipt.publicKey; // then: send(await client.poolWithdraw({ receipt, owner, destToken: usdc })), and poolClose({ receipt, owner }) for the rent
}
```

What is asked for can never pay more than it was worth when it was asked, and pays less after a loss. `slotsToText(slots, await readSlotMs(connection))` turns a wait into words.

## Which markets are ours

`CompanionClient.findMarketRecord(market)` reads the Launcher's records of a market (one row each) and everything they rest on. A row's `kind` is `"verified"` (a Pyth feed, checked by the program), `"user"`
(any token, priced by our own pushers; nobody has verified it, and the page has to say so), or `null` with `why`.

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
