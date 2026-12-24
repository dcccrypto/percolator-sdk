# @percolator/lean

TypeScript SDK for the **rewritten Percolator Core** (`coreRules: "rewrite-v1"`), for its programs OracleAdapter, InsuranceModule and PropAmm, and for the
add-ons Launcher, FeedRelay, PushFeed and RiskController. The older Core rules are served by the SDK on the main branch, not by this one.

> Beta. Not audited. Nothing here has run on mainnet. The tests run every part against the real program builds on a local machine (LiteSVM);
> CI runs only the offline ones.

```
npm install @percolator/lean@beta @solana/web3.js @solana/spl-token
```

ESM only, Node >= 20.19, browser safe (a browser bundle needs a `buffer` polyfill).

## From nothing to a closed trade

You need: the address of an RPC node, the network's manifest (one JSON file with the public addresses), and a wallet file with some SOL and 100 of the
network's USDC. This is `examples/quickstart.mjs`; run it with `node quickstart.mjs <rpc url> <manifest.json> <wallet.json> [symbol]`.

```js
// node quickstart.mjs <rpc url> <manifest.json> <wallet.json> [symbol]
// Reads a market, puts 100 USDC in, buys, closes, and takes the money out again. The wallet needs some SOL for fees and 100 of the network's USDC.
import { readFileSync } from "node:fs";
import { Connection, Keypair } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { CompanionClient, LeanClient, companions, companionsFromManifest, deploymentFromManifest, sendIxs } from "@percolator/lean";

export async function quickstart(connection, manifest, wallet, symbol, log = console.log) {
  const { riskExit } = companions, me = wallet.publicKey, send = (ixs, ...signers) => sendIxs(connection, wallet, ixs, signers);

  // connect: which programs and accounts there are comes from the manifest
  const client = new LeanClient(connection, deploymentFromManifest(manifest));
  const addons = new CompanionClient(connection, companionsFromManifest(manifest));

  // read a market, and the pool that takes the other side of every trade in it
  const { address, market } = await client.getMarket(symbol);
  const pool = await addons.getRiskPool(address, client.coreKeys);
  if (!pool) throw new Error(`${symbol} has no pool`);
  log(`${symbol}: price ${Number(market.markPrice) / 1e6}, open interest ${Number(market.oiLong) / 1e6} contracts`);

  // an account for trading, and money in it. 1 USDC, 1 contract and a price of 1 are all 1_000_000n
  const account = Keypair.generate(), usdc = getAssociatedTokenAddressSync(client.deployment.quoteMint, me);
  await send([
    ...(await client.createPortfolio({ owner: me, portfolio: account.publicKey })),
    ...(await client.deposit({ portfolio: account.publicKey, depositor: me, sourceToken: usdc, amount: 100_000_000n })),
  ], account);

  // open: buy contracts for about 20 USDC, at most 1 % above the price of now
  const qty = (20_000_000n * 1_000_000n) / market.markPrice, order = { takerPortfolio: account.publicKey, buys: true, qty };
  const gate = await riskExit.openGate(connection, pool, order);
  if (gate.refusal) throw new Error(gate.text); // for example: the price is catching up, try again in a few seconds
  await send(await riskExit.buildTrade(connection, { ...pool, ...order, takerOwner: me, limitPx: (gate.mark * 101n) / 100n }));
  const [position] = await client.getPositions(account.publicKey);
  log(`open: ${position.side} ${Number(position.size) / 1e6} contracts, worth ${Number(position.notional) / 1e6}`);

  // close all of it. `rest` above 0 = one more order is needed for what was not opened with this pool
  for (let rest = 1n; rest > 0n; ) {
    const exit = await riskExit.buildExit(connection, { ...pool, holderPortfolio: account.publicKey, holderOwner: me });
    if (exit.ixs.length) await send(exit.ixs);
    rest = exit.rest;
  }

  // take out all that is free now. A gain is paid out of what the losing side has paid in, so a part of it can come later
  const { amount } = await client.getWithdrawable(account.publicKey);
  await send(await client.withdraw({ portfolio: account.publicKey, owner: me, destToken: usdc }));
  log(`closed, ${Number(amount) / 1e6} USDC back in the wallet`);
  return { account: account.publicKey, amount };
}

if (process.argv[1]?.endsWith("quickstart.mjs")) {
  const [rpc, manifest, wallet, symbol] = process.argv.slice(2), json = (f) => JSON.parse(readFileSync(f, "utf8")), m = json(manifest);
  await quickstart(new Connection(rpc, "confirmed"), m, Keypair.fromSecretKey(Uint8Array.from(json(wallet))), symbol ?? Object.keys(m.markets)[0]);
}
```

All money, prices and sizes are whole numbers (bigint) with six decimals. Nothing here signs or sends except `sendIxs`: every other function gives back
instructions, and `signersOf(ixs)` names who must sign them.

## What can go wrong, and how you see it

- **A function throws before anything is sent** when the program would refuse, with the reason as a sentence. Reads throw when an account is not what the manifest says, or when
  a node's answers do not fit together: read again.
- **The chain refuses.** `sendIxs` throws the node's error; `customErrorCode(e)` is the number, `explainLeanError` and `describeCompanionError` say what it means.
- **The price moves between your click and the block.** Every order names its worst price, and `buildTrade` throws without one. For trades against the PropAmm, sign what was shown:
  `openPosition({ ...preview, taker })`. A pool deposit and withdrawal name the least they accept in the same way.
- **New positions are shut for a moment.** The pool takes them only while the market's price is close to the public one (error 1034). `openGate` says so before, with a text for the
  user. Closing what was opened with the pool works in every one of these states.
- **An exit can end a market.** When the price is too old and the pool cannot close the position by itself, `buildExit` winds the market down, for everybody: `steps` contains
  `windDown`. Say so before the user signs.

## The pool behind a market

Every market of the Launcher has a `buffer` pool. It pays first when a loser cannot, and gets a part of the fees. Anybody can put money in and can lose it.

```js
const quote = await client.previewPoolDeposit({ market, kind: "buffer", amount });          // { shares, minShares, .. }
await client.poolDeposit({ ...quote, owner, sourceToken, receipt });                         // a new receipt is a fresh key pair and signs
const stake = await client.getStake(receipt);                                               // worth, request, cooldownUntil
await client.poolRequestWithdraw({ receipt, owner });                                        // then wait pool.withdrawDelaySlots
await client.poolWithdraw({ receipt, owner, destToken });
```

What is asked for can never pay more than it was worth when it was asked, and pays less after a loss. `slotsToText(slots, await readSlotMs(connection))` turns a wait into words.

## Which markets are ours

`CompanionClient.findMarketRecord(market)` reads the Launcher's record of a market and everything it rests on. `kind` is `"verified"` (a Pyth feed, checked by the program), `"user"`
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
pnpm release:dryrun                                       # pack, install, ESM / tsc / browser bundle smoke; never publishes
```
