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

You need: Node 22 or newer, the address of an RPC node, the network's manifest (one JSON file with the public addresses), and a wallet file with some SOL and
100 of the network's USDC. The manifest names the programs, the three price servers (`orderServers`) and, under `markets`, each market by a symbol
(`{ "COIN": { "market": "<address>", "marketId": "7" } }`); only the calls that take a symbol need that entry. This is `examples/quickstart.mjs`; run it with
`node quickstart.mjs <rpc url> <manifest.json> <wallet.json> [symbol]`.

```js
// node quickstart.mjs <rpc url> <manifest.json> <wallet.json> [symbol]        (Node 22 or newer)
// Reads a market, puts 100 USDC in, buys for about 20, closes, and takes the money out again. The wallet needs some SOL for fees and 100 of the network's USDC.
// If it stops half way, it says why. Run it again: it finds your seat, closes what is open and takes the money out, also without the price servers.
import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { CompanionClient, LeanClient, companions, companionsFromManifest, customErrorCode, deploymentFromManifest, describeCompanionError, explainLeanError, sendIxs } from "@percolator/lean";

const { poolOrders, riskExit, orderErrorText } = companions;
// What a pool may ask on top of the price is chosen by whoever made the pool. Above 5 % this program does not trade
const MAX_COST_BPS = 500n;
/** a refusal in words: of the price servers, of an add-on program, or of Core */
const words = (code) => orderErrorText(code) ?? (typeof code === "string" ? `refused: ${code}` : describeCompanionError(code)?.name ?? explainLeanError({}, null, `custom program error: 0x${code.toString(16)}`).line);
const why = (e) => (customErrorCode(e) === null ? e.message : words(customErrorCode(e)));
/** What your price limit is counted from: the market's price, as the node says it. A node that is wrong does not set your limit alone: it is never worse for you than the price of the servers (the middle one of
 *  three) by more than `far` %. The market follows a fast token with a delay, so for a close that has to be a good deal */
const fair = (mark, prices, buys, far) => {
  const p = prices.toSorted((a, b) => (a < b ? -1 : 1)), said = p.length < 2 ? mark : (p[buys ? 1 : p.length - 2] * (buys ? 100n + far : 100n - far)) / 100n;
  return said < mark === buys ? said : mark;
};

/** `wait`: how many ms it stays to see a close filled that is asked on the chain */
export async function quickstart(connection, manifest, wallet, symbol, log = console.log, wait = 60_000) {
  const me = wallet.publicKey, send = (ixs, ...signers) => sendIxs(connection, wallet, ixs, signers), usd = (x) => Number(x) / 1e6;

  // connect: which programs, accounts and price servers there are comes from the manifest
  const client = new LeanClient(connection, deploymentFromManifest(manifest)), usdc = getAssociatedTokenAddressSync(client.deployment.quoteMint, me);
  const addons = new CompanionClient(connection, companionsFromManifest(manifest));

  // your seat in the pool of this market, if you have one: it owns your trading account there, and only your wallet can take money out of it
  if (!manifest.markets[symbol]) throw new Error(`the manifest has no market ${symbol}, only ${Object.keys(manifest.markets).join(", ")}`);
  const market = new PublicKey(manifest.markets[symbol].market);
  const findSeat = async () => (await poolOrders.findSeats(connection, addons.programs.riskController, me)).find((s) => s.pool.market.equals(market));
  let seat = await findSeat(), account = seat?.portfolio, desk = null, refused = null, late = null, amount = 0n;
  try {
    if (!seat) {
      // read the market, and the pool that takes the other side of every trade in it
      const { market: now } = await client.getMarket(symbol), pool = await addons.getRiskPool(market, client.coreKeys);
      if (!pool) throw new Error(`${symbol} has no pool`);
      if (now.statusName !== "Active") throw new Error(`${symbol} is ending and takes no new positions`);
      log(`${symbol}: price ${usd(now.markPrice)}, open interest ${usd(now.oiLong)} contracts`);

      // the cost, before any money moves
      const costBps = pool.riskCfg.spreadBps + pool.riskCfg.utilMaxBps, percent = Number(costBps) / 100;
      if (costBps > MAX_COST_BPS) throw new Error(`this pool may ask up to ${percent} % on top of the price: too much`);
      desk = await poolOrders.OrderServers.connect(addons.deployment.orderServers, pool);
      const { minUsd } = await desk.look(), has = await connection.getTokenAccountBalance(usdc).then((b) => BigInt(b.value.amount), () => 0n);
      if (minUsd > 20_000_000n) throw new Error(`the smallest order here is ${usd(minUsd)} USDC`);
      if (has < 100_000_000n) throw new Error(`the wallet has ${usd(has)} USDC (${client.deployment.quoteMint.toBase58()}), 100 are needed`);

      // seat, trading account and 100 USDC in it: one transaction
      const fresh = Keypair.generate(), deposit = await client.deposit({ portfolio: fresh.publicKey, depositor: me, sourceToken: usdc, amount: 100_000_000n });
      account = fresh.publicKey;
      await send([...poolOrders.newSeatIxs(pool, { wallet: me, portfolio: account }), ...deposit], fresh);
      seat = await findSeat();
      if (!seat) throw new Error("the node does not show the new seat yet");
      log(`your trading account: ${account.toBase58()}, with 100 USDC in it`);

      // open for about 20 USDC. An order is signed, not sent as a transaction: the servers put the next price to it and send it. That price is at most 1 %
      // from the market's (ORDER_GAP); on top of it comes the pool's cut. Refused because the price moved = nothing was bought: look again, twice at most
      for (let tries = 3; tries > 0; tries--) {
        const { market: { markPrice } } = await client.getMarket(symbol), qty = (20_000_000n * 1_000_000n) / markPrice; // 1 USDC, 1 contract and a price of 1 are all 1_000_000n
        const { prices } = await desk.look(), worst = (fair(markPrice, prices, true, 0n) * (10_000n + poolOrders.ORDER_GAP) * (10_000n + costBps)) / 100_000_000n + 1n;
        log(`buying ${usd(qty)} contracts at about ${usd(markPrice)}: the pool asks at most ${percent} % on top, the worst price taken is ${usd(worst)}`);
        const order = await desk.send(connection, { wallet: me, key: wallet, buys: true, qty, worst });
        refused = order.filled ? null : words(order.code);
        if (order.filled) log(`bought at ${usd(order.px)}`);
        if (order.filled || !["worst", "far", "late", "busy", "twice", "price"].includes(order.code)) break;
      }
    }

    // close all of it. What was opened with the pool goes back at the price, without a cut
    const { pool, address, portfolio } = seat, position = (await client.getPositions(portfolio)).find((p) => p.market.equals(market));
    if (position) {
      const long = position.side === "long", { market: now } = await client.getMarket(symbol);
      // a close goes at the worse of the market's price and the pushers', so the limit counts from that one. The market's own stands still while nobody cranks it
      const { feedProof } = (await addons.getRiskPool(market, client.coreKeys).catch(() => null)) ?? {}, feed = feedProof && (await connection.getAccountInfo(feedProof.feed).catch(() => null))?.data;
      const said = feed?.length === companions.pushFeed.FEED_SIZE ? companions.pushFeed.parseFeed(feed).price : 0n, price = said > 0n && said < now.markPrice === long ? said : now.markPrice;
      const from = (prices) => fair(price, prices, !long, 20n), limit = (prices) => (from(prices) * (long ? 95n : 105n)) / 100n;
      log(`open: ${position.side} ${usd(position.size)} contracts, worth ${usd(position.notional)}`);
      // the market is ending: everybody leaves at its last price, without an order. Or the closing of a broke account has cut the position down to nothing: it is cleared away
      if (now.statusName !== "Active" || position.closeSize === 0n) {
        await send((await riskExit.buildExit(connection, { ...pool, holderPortfolio: portfolio, holderOwner: address })).ixs);
      } else {
        // an order to the price servers fills in seconds. They refuse it while a close of your own is asked on the chain; one that nobody has filled for long is taken back
        const wish = await poolOrders.readSeat(connection, pool, me), own = wish.asked && !wish.forced, old = own && wish.slot > wish.askSlot + 100n;
        if (old) await send([poolOrders.dropClose(pool, { seat: address, signer: me })]);
        if (!own || old) desk ??= await poolOrders.OrderServers.connect(addons.deployment.orderServers, pool).catch(() => null);
        const see = await desk?.look().catch(() => null), worst = limit(see?.prices ?? []);
        let closed = false;
        if (see) {
          const order = await desk.send(connection, { wallet: me, key: wallet, buys: !long, qty: poolOrders.ALL, reduceOnly: true, worst });
          if (order.filled) log(`closed at ${usd(order.px)}`);
          else if (order.code === "worst") throw new Error(`not closed: ${words(order.code)}`); // your own limit: it would stop the other way too
          closed = order.filled;
        }
        // the way without the servers: the wish to close is written on the chain, and filled at a price that is made 15 slots after it or later. That takes a keeper, or, in a market of our own pushers, you.
        // Again and again, because a fill closes only what the pool can take, and the pool can take the seat over in the meantime. What cannot be done yet the program refuses: then the next round
        if (!closed) log(`closing it on the chain at ${usd(worst)} or better, 5 % from ${usd(from(see?.prices ?? []))}; a part that the pool itself closes meanwhile goes at most 10 % from the market's`);
        const seatIs = { seat: address, signer: me }, soon = [1042, 1052], byPool = (x) => x.forced && x.slot <= x.askSlot + poolOrders.PUSH_LIFE; let held = null; // 1042: a wish is there already, or none. 1052: not yet, or too late
        for (const end = Date.now() + wait; !closed && !late; ) {
          const mine = await poolOrders.readSeat(connection, pool, me), left = (await client.getPositions(portfolio)).find((p) => p.market.equals(market));
          if (!left || left.closeSize === 0n) { closed = true; break; }
          const wished = mine.asked && mine.askQty !== 0n, stale = mine.asked && (wished ? mine.slot > mine.ownSlot + 100n : !byPool(mine)); // `askQty` 0: only the pool closes it
          const { market: { oracleAuth, lastOracleSlot, maxStaleness } } = await client.getMarket(symbol), dead = mine.slot - lastOracleSlot > maxStaleness; // no price for that long: first a crank, for nobody can fill a wish there, and it holds the money
          const ixs = [...(stale ? [poolOrders.dropClose(pool, seatIs)] : []), ...(!dead && (!wished || stale) ? [poolOrders.askClose(pool, { ...seatIs, qty: poolOrders.ALL, worst })] : [])];
          if (ixs.length) await send(ixs).catch((e) => { if (!soon.includes(customErrorCode(e))) throw e; });
          if (feed?.length === companions.pushFeed.FEED_SIZE) {
            const { relayCfg, feed: source } = feedProof, holds = (await client.getPortfolio(pool.lpPortfolio)).legs.length > 0;
            const settle = async () => {
              const no = await send([poolOrders.fresh(pool, portfolio), ...(holds ? [poolOrders.fresh(pool, pool.lpPortfolio)] : []), poolOrders.settleClose(pool, { seat: address, portfolio, relayCfg, price: source })]).then(() => null, (e) => customErrorCode(e));
              if (!soon.includes(no)) held = no;
            };
            // a close goes at the worse of the pushers' price and the market's own, and that one stands still while nobody cranks it. The pool's own close waits for nothing, so it goes first
            const step = () => send([poolOrders.look(pool), companions.feedRelay.crank(addons.programs.feedRelay, { cfg: relayCfg, market, source, relayPda: oracleAuth, percolator: pool.percolator, pool })]).catch(() => {}); // refused: somebody was first
            for (const next of byPool(mine) ? [settle, step] : [step, settle]) await next();
          }
          if (Date.now() < end) { await new Promise((ok) => setTimeout(ok, 1000)); continue; }
          late = { worst, dead, say: [byPool(await poolOrders.readSeat(connection, pool, me)) ? "the pool itself closes this position now, at most 10 % from the market's price" : !dead && `a close of it is asked on the chain at ${usd(worst)} or better: it takes about 20 seconds, or longer while the market's price has not come to that, waits until the pool has closed other seats, or the pool has no money for all of it`,
            held && `The program's last answer to that close: ${held}, ${words(held)}`,
            dead && "This market has had no price for a long time, and a close needs one. If none comes any more, client.startWindDown({ market }) ends the market for everybody, at its last price, and then this program takes the money out"].filter(Boolean).join(". ") };
        }
      }
    }

    // take out all that is free now. A gain is paid out of what the losing side has paid in, so a part of it can come later: then the seat stays
    if ((await poolOrders.readSeat(connection, pool, me))?.asked) { // while a close is asked, nothing is paid out. It can be taken back after 20 seconds (1052: too early)
      for (const end = Date.now() + wait; ; await new Promise((ok) => setTimeout(ok, 1000))) {
        const no = await send([poolOrders.dropClose(pool, { seat: address, signer: me })]).then(() => null, (e) => e);
        if (!no) break;
        if (customErrorCode(no) !== 1052) throw no;
        if (Date.now() < end) continue;
        if (late) break;
        throw no;
      }
    }
    // a market that has ended pays a gain only when somebody asks for it
    if ((await client.getPortfolio(portfolio)).legs.length && (await client.getMarket(symbol)).market.statusName === "Resolved") await send(await client.claimResolved({ portfolio, market }));
    const { legs } = await client.getPortfolio(portfolio);
    ({ amount } = await poolOrders.seatWithdrawable(connection, seat));
    if (amount > 0n) await send(poolOrders.seatWithdraw(pool, { ...(await client.vaultAccounts()), wallet: me, portfolio, holds: legs.length > 0, dest: usdc, tokenProgram: TOKEN_PROGRAM_ID, amount }));
    log(`${usd(amount)} USDC back in the wallet`);
    if (late && legs.length) { // a part is still open: its margin stays here, and the close is asked again
      const { asked } = await poolOrders.readSeat(connection, pool, me), left = (await client.getPositions(portfolio)).find((p) => p.market.equals(market));
      if (left && !asked && !late.dead) await send([poolOrders.askClose(pool, { seat: address, signer: me, qty: poolOrders.ALL, worst: late.worst })]);
      if (left) throw new Error(`${usd(left.closeSize)} contracts are still open: ${late.say}`);
    }
    const rest = await client.getPortfolio(portfolio), owed = rest.legs.reduce((sum, l) => sum + l.posPnl, 0n);
    if (owed > 0n) log(`a gain of ${usd(owed)} USDC is still owed to you: run this program again later to take it out`);
    if ((await client.getPositions(portfolio)).length) throw new Error("a position is open"); // an order from before can have filled just now
    if (!rest.legs.length && rest.capital > 0n) throw new Error(`${usd(rest.capital)} USDC are still in it`);
    if (!rest.legs.length) await send([poolOrders.closeSeat(pool, { wallet: me, portfolio })]) // empty: its rent comes back too
      .catch((e) => log(`the money is out, but the node does not say that the empty account is closed: ${why(e)}`));
  } catch (e) {
    const where = seat ? "Your money is" : "If the deposit went through, your money is"; // the answer of the node can be lost
    throw new Error(account ? `${why(e)}. ${where} in the trading account ${account.toBase58()}: run this program again` : why(e), { cause: e });
  } finally { desk?.close(); }
  if (refused) throw new Error(`the order was not filled, and the money is back in the wallet: ${refused}`);
  return { account, amount };
}

if (process.argv[1]?.endsWith("quickstart.mjs")) {
  const [rpc, manifest, wallet, symbol] = process.argv.slice(2), json = (f) => JSON.parse(readFileSync(f, "utf8")), m = json(manifest);
  await quickstart(new Connection(rpc, "confirmed"), m, Keypair.fromSecretKey(Uint8Array.from(json(wallet))), symbol ?? Object.keys(m.markets)[0]);
}
```

**What it costs.** `riskCfg.spreadBps + riskCfg.utilMaxBps` is the most that the pool may ask on top of the price, chosen by whoever made it. Show it, and the worst price, before the
user signs, and stop above what is fair. Closing what was opened with the pool pays none of it. Core's trade fee, at most `market.tradeFeeBps` of the trade's value, comes on top of both.

**How an order fills.** You sign 96 bytes (`worst` is in them), three servers get them, and two of them put the first price made after your order next to it and send one transaction. Nobody
can fill it at a worse price, twice, or later than 25 slots after you signed (6 to 10 s when the network runs well). One of the servers may lie: `send` says `filled: true` only for a transaction that is
on the chain, and `filled: false` only when the order can never fill any more. (Two exceptions, both with a node that is wrong: it says a slot that is too far ahead while the servers are silent or lie and the chain is slow; or it says the right slot and shows the seat as it was some slots before. So after `late` read the seat's position before you order again.) It knows that at once when all three servers refuse before any of them has signed, and else after the order's last slot.
When it cannot know, it throws after about a minute: the node does not answer, or it and the servers contradict each other about the time. Read the seat's position then, before you send another order.

**Other orders.** Sell short with `buys: false`; `worst` is then the least you take: `markPrice * (10_000n - ORDER_GAP) * (10_000n - costBps) / 100_000_000n`. Close a part with
`reduceOnly: true` and a `qty`. To turn a position round, close it first: in one order the closing part would pay the pool's cut too.

**On a web page** the wallet signs once: `newSeatIxs(pool, { wallet, portfolio, key, keyEnd })` gives a key that lives in the browser the right to trade until slot `keyEnd`, never to withdraw.
Pass `servers.send` that key, `{ publicKey, sign(bytes) }` with a WebCrypto Ed25519 key. `setKey` adds a device or takes one away.

**Without the price servers** nothing can be opened, and a position can still be closed: a wish to close is written on the chain, and anybody can fill it, a keeper or you. These are the calls. What cannot be done now the program refuses with a number, so
send, look at the number, and go on; the program above does that once a second. A transaction that landed does not mean that something was closed: read the seat and the position again.

| Call (`poolOrders`) | Who | What it does, and what the program says |
|---|---|---|
| `askClose(pool, { seat, signer, qty, worst })` | wallet, trading key | writes the wish. 1042: one is open already. 1044: not a key of this seat |
| `fresh` of the seat's account and of the pool's (each only when it holds a position), then `settleClose(pool, { seat, portfolio, relayCfg, price })` | anybody | fills the wish. 1052: not yet, or too late; or the wish stood beside a close by the pool and the price is more than 10 % from the market's. 1041: the seat is not there any more. 106: the market has had no price for `maxStaleness` slots, `crank` first. 108: the money that is settled does not pay the way from the market's price to the pushers'. 107: what stays open would not have its margin, or the pool has no room for it now, or (from `fresh`) the seat has lost more than it has. It lands and closes nothing when there is no wish. It lands and **ends** the wish when the price is past `worst`, or more than Core trades from the market's (10 % with the usual margins) and the pool does not hold the other side of all of it: ask again |
| `look(pool)` and right behind it `feedRelay.crank(..)` with `pool`, in one transaction | anybody | moves the market's price towards the pushers'. 984: without `pool`. It lands and moves nothing when the pushers have not agreed anew, or while the price waits (below) |
| `dropClose(pool, { seat, signer })` | wallet, trading key | takes the wish back. 1052: in its first 20 s, or only the pool closes the seat, for 150 slots. 1042: there is none |
| `closeWinner(pool, { seat, portfolio })`, then `fresh` and `settleClose` as above | anybody | closes a seat that wins against a pool that has lost too much. It lands and does nothing when there is nothing to do |
| `closeUnder(pool, { relayCfg, source, seats })` | anybody | closes seats under `closeLine`, and those that have lost more than they have. 106: no price for `maxStaleness` slots, `crank` first. Seats above the line are left out without an error |

**When.** In a market of our own pushers a wish is filled at a price that they agreed on 15 slots after it or later and that is at most 60 slots old, for 150 slots (`PUSH_LIFE`). In a verified market it is the first Pyth price that is made 12 s after it, and it has to be there within 20 s of the wish: that takes a keeper with the right price account. After that `dropClose` and ask again. In a market without a price for `maxStaleness` slots `crank` first and ask then: nobody can fill a wish there, and it holds your money. A fill closes as much as the
pool has the money for, and the rest stays asked for. While a wish of yours is open, nothing can be withdrawn, unless the pool closes the seat as well.

**At which price.** The worse of two: the pushers' and the market's own. The market's own moves only when somebody cranks it, at most 0.9 % each time, and once for each new agreement of the pushers a 1500th for each slot since the crank before (25 of them at most). A gain that it has not reached yet is not paid, so crank before you settle. Count `worst` from the
worse of the two (`pushFeed.parseFeed`), as the program above does. The pool can close the seat itself in the meantime, which a stranger can bring about: **that part goes at up to 10 % from the market's price, whatever your `worst` says**; the rest keeps your `worst`.

**What can hold it up.** (a) *Core still owes your seat a gain* (108): it is paid once the seats that lost it are refreshed, with `fresh(pool, portfolio)` for each of them. (b) *The pushers' price is too far from the market's*: crank until it is nearer. (c) *The seat has less money than the way to that price*: only that price can help, or more money. (d) *The market's price waits*, because the pool has
lost too much (`markWaits`): it goes no further against the pool until the seats that win against it are closed. A keeper does that, or anybody: `closeWinner` and `settleClose` for each, and `closeUnder` for one that is broke. When Core has cut the pool's position, it waits both ways until somebody has looked: therefore the `look` before every `crank`. (e) *The pool has no money for all of it* (107): `dropClose`,
take out what `seatWithdrawable` says, ask again. The program above does that when its time is up; then only the margin stays behind what is still open.

```js
const { relayCfg, feed: price } = (await addons.getRiskPool(market, client.coreKeys)).feedProof; // `fresh` only for an account that holds a position
await sendIxs(connection, wallet, [poolOrders.fresh(pool, seat.portfolio), poolOrders.fresh(pool, pool.lpPortfolio),
  poolOrders.settleClose(pool, { seat: seat.address, portfolio: seat.portfolio, relayCfg, price })], []);
```

**Where is my money?** `findSeats(connection, programs.riskController, wallet)` gives every seat of a wallet: `address`, `portfolio` (its trading account), `pool`, `riskCfg` (what the pool may ask). It also finds
them when the market has ended and was closed: enough for `seatWithdraw`, which needs no price server. If a position is left in a market that is ending, `riskExit.buildExit` comes first, without any order.
A gain that is still owed when the market is resolved (`statusName` "Resolved") is paid by `client.claimResolved({ portfolio, market })`, not by a refresh; then `seatWithdraw`.

**How am I doing?** `client.getHealth(portfolio)` gives `equity` (what the account is worth now, the locked margin in it), `maintenanceMargin`, `free` and `state`; `getLiquidationPrice(portfolio, symbol)` the price at
which it gets too little, or null (for a seat give `poolOrders.closeLine` as the third argument: see "Your margin gets too small"); `getPositions` size, side and worth. `getWithdrawable` leaves the initial margin of an open position in, which is more than the maintenance margin.
For a seat ask `poolOrders.seatWithdrawable(connection, seat)`: its pool keeps the margin at its own leverage in, which is more again. With 2x and a position of 40 USDC, 20 USDC stay.

**One dex, one client.** A manifest names one dex: one vault and the markets in it. Where a network has two (users' markets in one, markets on public feeds in the other), it has two manifests, and you make one
`LeanClient` for each. The dex of users' markets is closed (`(await client.getDex()).closed`): only pools and their seats have trading accounts there. So no other wallet stands against a pool behind its back, and
`createPortfolio` and `takeover` throw there before anything is sent. Everything on this page works from a seat. A seat in a dex that the network has left behind is not lost: `quickstart.mjs` with that
dex's manifest finds it, closes and takes the money out, as long as the market has a price. After that its text names the last way: see "An exit can end a market".

**Older pools** (`riskCfg.version` 7) take the order as a transaction: `riskExit.priceGate` (is it open, and what may it ask), `buildTrade`, `buildExit`. The builders of one kind throw for the other.

All money, prices and sizes are whole numbers (bigint) with six decimals. Two functions sign and send: `sendIxs` a transaction, and `send` of `OrderServers` an order.
Every other one gives back instructions, and `signersOf(ixs)` names who must sign them.

## What can go wrong, and how you see it

- **An order is refused.** `send` gives `{ filled: false, code }`: a word that two servers said, or the program's number. `orderErrorText(code)` is the sentence for the user. This order can never fill any
  more, so you can sign again; after `"number"` (another device, or a close asked on chain, was faster) look at the position first. If `send` throws, the node could not say what became of the order: read
  the position before you sign again.
- **Most other refusals come before anything is sent.** Opening against the PropAmm, deposits, withdrawals and exits are worked out as the program would, from what the node shows now, and throw
  with the reason as a sentence. Reads throw when an account is not what the manifest says, or when a node's answers do not fit together: read again.
- **The chain refuses a transaction**, because something changed until the block. `sendIxs` throws the node's error; `customErrorCode(e)` is the number, `explainLeanError` says what a number of
  Core or the InsuranceModule means, `describeCompanionError` names one of the other add-ons.
- **The price moves between your click and the fill.** Every order names its worst price: `worst` in a signed order, `limitPx` in `buildTrade` and `buildExit` (there without one, a part that was not
  opened with the pool closes at any price). For trades against the PropAmm, sign what was shown: `openPosition({ ...preview, taker })`. A pool deposit and withdrawal name the least they accept.
- **New positions are shut for a moment**, when the market's price and the servers' are more than 1 % apart (`far`), or nobody has a live price (`price`). Closing waits only while the
  servers' own prices are more than 0.5 % apart. Whatever a close is refused for, but for your own `worst`, it can be asked on the chain then (`askClose`).
- **Your margin gets too small.** `client.deposit` into the seat's trading account adds money. Under `poolOrders.closeLine(market)` (the maintenance
  margin; on a user's market a quarter of the way from there to the initial margin, so 12.5 % with 10 and 20) anybody may close the position against the pool, at the market's price less Core's
  liquidation fee or at the source's price, whichever is worse, never for more than the seat has. What is left stays yours. (With more than the maintenance margin you are left alone while the pushers' price is more than 1 % from the market's, until that has followed.) An order that you signed before no longer fills then (`"number"`).
- **The pool closes a winning position.** When a user's market has cost its pool too much (`lossBook(..).closeWinners`), anybody may have the positions against it closed at once, without a
  fee. That price is the token's or the market's, whichever is worse for you, and at most 10 % from the market's: the gain is yours, less at most 10 % of the position. Until then
  (`seat.forced`) you can close by an order of your own, with your own worst price, and withdraw what is free, but not open. The pool closes only as much as it holds of the other side;
  for the rest ask yourself (`askClose`), also while the pool's close is on the seat. That can be filled for `PUSH_LIFE` slots (a minute). After that `dropClose` frees the seat. Until then the seat can open nothing, and `closeSeat` does not give its account back.
- **A position gets smaller by itself.** When one side of a user's market holds more than half of its pool's money, anybody may close two seats against each other, at the token's price and without a fee. That
  price is at most 1 % from the market's, so it costs at most 1 % of the part that is closed. So close with `reduceOnly: true` and `qty: ALL`, which never turns a position round that was cut in the meantime.
- **A position can be cut down to nothing.** When an account goes broke with more than it has, Core shortens the positions on the other side. One that is left with no contract (`getPositions`: `closeSize` 0) is worth
  nothing any more, and no order can close it. `riskExit.buildExit` clears it away; the seat's money was free before that already.
- **A whole position can be too much at once.** After a large move the pool may lack the money to take all of it back (errors 107, 108, 1031, 1035): close a part. 108 can also mean that Core still owes your seat a gain, and that what is settled does not pay the way from the market's price to the token's. And with the token further from the market's price than Core trades (10 % with the usual margins) the pool closes only what it holds of the other side: then the market's price has to come nearer first. What helps with each stands under "Without the price servers". For an older pool
  `riskExitFallback.exitWithSplitFallback` does that; it never ends a market unless called with `windDown: true`. The other way round, at a price more than 10 % from the market's, Core can refuse a
  part (107) and take the whole. So do not promise that everybody can close everything at any time.
- **An exit can end a market.** When nobody has priced it for `maxStaleness` slots, the last way out is Core's: `buildExit` then winds the market down, for everybody, and `steps` contains `windDown`.
  Say so before the user signs. In an older pool, what was opened with it still leaves at the mark first, as much as the pool can close.
- **A node can be behind.** After `sendIxs`, and after a fill that `send` reports, nothing that is read over the same connection is older than that transaction. For a transaction that was sent another way (a wallet that sends by
  itself), call `noOlderThan(connection, slot)` with the slot it landed in.
- **You trust your node.** One that lies can hide a fill or show you a position that is not there, so use one that you or somebody you trust runs. Some lies are caught: a slot or a price limit that two price
  servers do not bear out (while they are silent, a slot that it does not say again), a rent of more than twice the known one, an account that belongs to another program.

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
  log(`worth ${Number(worth) / 1e6} USDC, to be taken in ${slotsToText(until - pool.slot, await readSlotMs(connection).catch(() => 400))}`); // a node that has just begun has no samples of its slot time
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
