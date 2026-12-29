// A tool of the tests, not a part of the package: `examples/quickstart.mjs`, and behind it the whole way out with the plain calls (askClose, crank, settleClose, dropClose ...) when the price servers are away,
// for a market in any state. It shows on the real programs that those calls bring a seat out. The page does it with "Close with your wallet".
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { CompanionClient, LeanClient, companions, companionsFromManifest, customErrorCode, deploymentFromManifest, describeCompanionError, explainLeanError, sendIxs } from "../../src/index.js";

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
      let proof = null; // where our own pushers write. Read again each time, for a node can fail to answer; null: it did, or this is a verified market
      const pushed = async () => {
        proof ??= (await addons.getRiskPool(market, client.coreKeys))?.feedProof;
        const data = proof && (await connection.getAccountInfo(proof.feed))?.data, feed = data?.length === companions.pushFeed.FEED_SIZE ? companions.pushFeed.parseFeed(data) : null;
        return feed?.price > 0n ? feed : null;
      };
      const said = (await pushed().catch(() => null))?.price ?? 0n, price = said > 0n && said < now.markPrice === long ? said : now.markPrice;
      /** Does the seat's money not pay for the way from the market's price to the pushers'? Then no close goes at that price */
      const short = async (mark, feed, size) => {
        const way = feed ? ((long ? mark - feed.price : feed.price - mark) * size) / 1_000_000n : 0n;
        return way > 0n && (await client.getHealth(portfolio).then((h) => h.equity, () => 0n)) < way;
      };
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
        const seatIs = { seat: address, signer: me }, soon = [1042, 1052]; let held = null; // 1042: a wish is there already, or none. 1052: not yet, or too late
        for (const end = Date.now() + wait; !closed && !late; ) {
          const mine = await poolOrders.readSeat(connection, pool, me), left = (await client.getPositions(portfolio)).find((p) => p.market.equals(market));
          if (!left || left.closeSize === 0n) { closed = true; break; }
          const wished = mine.asked && mine.askQty !== 0n, stale = wished && mine.slot > mine.ownSlot + 100n; // `askQty` 0: only the pool closes it, and a wish of yours fits beside it
          const { market: { oracleAuth, lastOracleSlot, maxStaleness, markPrice } } = await client.getMarket(symbol), dead = mine.slot - lastOracleSlot > maxStaleness; // no price for that long: first a crank, for nobody can fill a wish there, and it holds the money
          const ixs = [...(stale ? [poolOrders.dropClose(pool, seatIs)] : []), ...(!dead && (!wished || stale) ? [poolOrders.askClose(pool, { ...seatIs, qty: poolOrders.ALL, worst })] : [])];
          if (ixs.length) await send(ixs).catch((e) => { if (!soon.includes(customErrorCode(e))) throw e; });
          const feed = await pushed().catch(() => null);
          if (feed) {
            const { relayCfg, feed: source } = proof, holds = (await client.getPortfolio(pool.lpPortfolio)).legs.length > 0;
            const settle = async () => {
              const no = await send([poolOrders.fresh(pool, portfolio), ...(holds ? [poolOrders.fresh(pool, pool.lpPortfolio)] : []), poolOrders.settleClose(pool, { seat: address, portfolio, relayCfg, price: source })]).then(() => null, (e) => customErrorCode(e));
              if (!soon.includes(no)) held = no;
            };
            // a close goes at the worse of the pushers' price and the market's own, and that one stands still while nobody cranks it. The pool's own close waits for nothing, so it goes first
            const step = () => send([poolOrders.look(pool), companions.feedRelay.crank(addons.programs.feedRelay, { cfg: relayCfg, market, source, relayPda: oracleAuth, percolator: pool.percolator, pool })]).catch(() => {}); // refused: somebody was first
            // A step towards a worse price is paid by your seat. When its money does not pay for all of the way, that would be for nothing: then only a market without a price gets one
            const steps = dead || !(await short(markPrice, feed, left.closeSize));
            for (const next of mine.forced ? [settle, step] : [step, settle]) if (steps || next === settle) await next();
          }
          if (Date.now() < end) { await new Promise((ok) => setTimeout(ok, 1000)); continue; }
          /** the last look, when the free money is out: what is still open is asked for once more, and here is why it is open. null: nothing is */
          late = async () => {
            const last = await poolOrders.readSeat(connection, pool, me), rest = (await client.getPositions(portfolio)).find((p) => p.market.equals(market)), feed = await pushed().catch(() => null);
            if (!rest) return null;
            const { market: m } = await client.getMarket(symbol), dead = last.slot - m.lastOracleSlot > m.maxStaleness, quiet = feed ? last.slot - feed.publishSlot : 0n;
            if (!last.asked && !dead) await send([poolOrders.askClose(pool, { seat: address, signer: me, qty: poolOrders.ALL, worst })]);
            const asked = `a close of it is asked on the chain at ${usd(worst)} or better`;
            return `${usd(rest.closeSize)} contracts are still open: ${[
              last.forced ? "the pool itself closes this position now, at most 10 % from the market's price" : !dead && asked,
              dead ? "This market has had no price for a long time, and a close needs one. If none comes any more, client.startWindDown({ market }) ends the market for everybody, at its last price, and then this program takes the money out"
              : quiet > poolOrders.PUSH_AGE ? `The pushers have said no new price for ${quiet} slots, and a close needs one that is made after it was asked`
              : (await short(m.markPrice, feed, rest.closeSize)) ? `At the pushers' price, ${usd(feed.price)}, this position has lost more than there is in the account: a better price closes it, or more money in the account`
              : !last.forced && "It takes about 20 seconds, or longer while the market's price has not come to that, waits until the pool has closed other seats, or the pool has no money for all of it",
              !dead && quiet <= poolOrders.PUSH_AGE && held && `The program's last answer to that close: ${held}, ${words(held)}`,
            ].filter(Boolean).join(". ")}`;
          };
        }
      }
    }

    // take out all that is free now. A gain is paid out of what the losing side has paid in, so a part of it can come later: then the seat stays
    if ((await poolOrders.readSeat(connection, pool, me))?.asked) { // while a close is asked, nothing is paid out. It can be taken back after 20 seconds (1052: too early)
      for (const end = Date.now() + wait; ; await new Promise((ok) => setTimeout(ok, 1000))) {
        const no = await send([poolOrders.dropClose(pool, { seat: address, signer: me })]).then(() => null, (e) => e);
        if (!no || customErrorCode(no) === 1042) break; // 1042: there is none any more, somebody has just filled it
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
    const open = late && legs.length ? await late() : null; // a part is still open: its margin stays here
    if (open) throw new Error(open);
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
