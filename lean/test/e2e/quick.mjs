// A tool of the tests, not a part of the package: a whole trade with the order servers. As an example for users it comes in its own PR.
// node quick.mjs <rpc url> <manifest.json> <wallet.json> [symbol]        (Node 22 or newer)
// Reads a market, puts 100 USDC in, buys for about 20, closes, and takes the money out again. The wallet needs some SOL for fees and 100 of the network's USDC.
// If it stops half way, it says why. Run it again: it finds your seat, closes what is open and takes the money out. Without the price servers: "Close with your wallet" on the page below
import { readFileSync } from "node:fs";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { CompanionClient, LeanClient, companions, companionsFromManifest, customErrorCode, deploymentFromManifest, describeCompanionError, explainLeanError, sendIxs } from "@percolator/lean";

const { poolOrders, orderErrorText } = companions;
const PAGE = "https://devnet.percolator.trade/portfolio"; // the app of this launch, on devnet
// What a pool may ask on top of the price is chosen by whoever made the pool. Above 5 % this program does not trade
const MAX_COST_BPS = 500n;
/** a refusal in words: of the price servers, of an add-on program, or of Core */
const words = (code) => orderErrorText(code) ?? (typeof code === "string" ? `refused: ${code}` : describeCompanionError(code)?.name ?? explainLeanError({}, null, `custom program error: 0x${code.toString(16)}`).line);
const why = (e) => (customErrorCode(e) === null ? e.message : words(customErrorCode(e)));
/** what the price servers say: the middle one of three prices, or of two the one that leaves more room */
const middle = (prices, buys) => prices.toSorted((a, b) => (a < b ? -1 : 1))[buys ? 1 : prices.length - 2];
/** What your price limit is counted from: `price`, but never worse for you than what the servers say by more than `far` %, so that a node that is wrong does not set your limit alone.
 *  A wrong node can still move the limit of a close from 5 % to about 25 % from the servers' price. And when the token has run far ahead for you, the limit can be better than the market's price: the order is refused until that has followed */
const fair = (price, prices, buys, far) => {
  const said = ((middle(prices, buys) ?? price) * (buys ? 100n + far : 100n - far)) / 100n;
  return prices.length > 1 && said < price === buys ? said : price;
};

export async function quickstart(connection, manifest, wallet, symbol, log = console.log) {
  const me = wallet.publicKey, send = (ixs, ...signers) => sendIxs(connection, wallet, ixs, signers), usd = (x) => Number(x) / 1e6;

  // connect: which programs, accounts and price servers there are comes from the manifest
  const client = new LeanClient(connection, deploymentFromManifest(manifest)), usdc = getAssociatedTokenAddressSync(client.deployment.quoteMint, me);
  const addons = new CompanionClient(connection, companionsFromManifest(manifest));

  // your seat in the pool of this market, if you have one: it owns your trading account there, and only your wallet can take money out of it
  if (!manifest.markets[symbol]) throw new Error(`the manifest has no market ${symbol}, only ${Object.keys(manifest.markets).join(", ")}`);
  const market = new PublicKey(manifest.markets[symbol].market);
  const findSeat = async () => (await poolOrders.findSeats(connection, addons.programs.riskController, me)).find((s) => s.pool.market.equals(market));
  let seat = await findSeat(), account = seat?.portfolio, desk = null, refused = null, amount = 0n;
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
    } else {
      // a close with your wallet that nobody has filled in its 150 slots (about a minute) is over, but it still stops your orders and holds the money: it is taken back
      const wish = await poolOrders.readSeat(connection, seat.pool, me);
      if (wish?.asked && !wish.forced && wish.slot > wish.askSlot + poolOrders.PUSH_LIFE) await send([poolOrders.dropClose(seat.pool, { seat: seat.address, signer: me })]);
    }

    // close all of it. What was opened with the pool goes back at the price, without a cut
    const { pool, portfolio } = seat, position = (await client.getPositions(portfolio)).find((p) => p.market.equals(market));
    if (position) {
      log(`open: ${position.side} ${usd(position.size)} contracts, worth ${usd(position.notional)}`);
      const long = position.side === "long", { market: { markPrice, statusName } } = await client.getMarket(symbol);
      if (statusName !== "Active" || position.closeSize === 0n) throw new Error(`${statusName !== "Active" ? `${symbol} is ending` : "the closing of a broke account has cut this position to nothing"}, so no order closes it`);
      desk ??= await poolOrders.OrderServers.connect(addons.deployment.orderServers, pool);
      // it goes at the worse of two prices, the market's and the token's, so your limit is 5 % from that one
      const { prices } = await desk.look(), token = middle(prices.length === 2 ? [...prices, markPrice] : prices, !long) ?? markPrice; // so that one of two servers cannot set it alone
      const worst = (fair(token < markPrice === long ? token : markPrice, prices, !long, 20n) * (long ? 95n : 105n)) / 100n;
      log(`closing at ${usd(worst)} or better: the market's price is ${usd(markPrice)}, the token's ${usd(token)}`);
      const order = await desk.send(connection, { wallet: me, key: wallet, buys: !long, qty: poolOrders.ALL, reduceOnly: true, worst });
      if (!order.filled) throw new Error(`not closed: ${words(order.code)}`);
      log(`closed at ${usd(order.px)}`);
    }

    // take out all that is free now. A gain is paid out of what the losing side has paid in, so a part of it can come later: then the seat stays
    if ((await client.getPortfolio(portfolio)).legs.length && (await client.getMarket(symbol)).market.statusName === "Resolved") await send(await client.claimResolved({ portfolio, market })); // the market has ended: what it owes is there
    const { legs } = await client.getPortfolio(portfolio), free = await poolOrders.seatWithdrawable(connection, seat);
    amount = free.amount;
    if (amount > 0n) await send(poolOrders.seatWithdraw(pool, { ...(await client.vaultAccounts()), wallet: me, portfolio, holds: legs.length > 0, dest: usdc, tokenProgram: TOKEN_PROGRAM_ID, amount }));
    log(`${usd(amount)} USDC back in the wallet`);
    const rest = await client.getPortfolio(portfolio), owed = rest.legs.reduce((sum, l) => sum + l.posPnl, 0n);
    if (owed > 0n) log(`a gain of ${usd(owed)} USDC is still owed to you: run this program again later to take it out of the trading account ${account.toBase58()}, or go to ${PAGE}`);
    if ((await client.getPositions(portfolio)).length) throw new Error("a position is open"); // an order from before can have filled just now
    if (!rest.legs.length && rest.capital > 0n) throw new Error(`${usd(rest.capital)} USDC are still in it${free.reason ? `: ${free.reason}` : ""}`);
    if (!rest.legs.length) await send([poolOrders.closeSeat(pool, { wallet: me, portfolio })]) // empty: its rent comes back too
      .catch((e) => log(`the money is out, but the node does not say that the empty account is closed: ${why(e)}`));
  } catch (e) {
    const where = seat ? "Your money is" : "If the deposit went through, your money is"; // the answer of the node can be lost
    throw new Error(account ? `${why(e).replace(/\.$/, "")}. ${where} in the trading account ${account.toBase58()}: run this program again, or go to ${PAGE}` : why(e), { cause: e });
  } finally { desk?.close(); }
  if (refused) throw new Error(`the order was not filled, and the money is back in the wallet: ${refused}`);
  return { account, amount };
}

if (process.argv[1]?.endsWith("quick.mjs")) {
  const [rpc, manifest, wallet, symbol] = process.argv.slice(2), json = (f) => JSON.parse(readFileSync(f, "utf8")), m = json(manifest);
  await quickstart(new Connection(rpc, "confirmed"), m, Keypair.fromSecretKey(Uint8Array.from(json(wallet))), symbol ?? Object.keys(m.markets)[0]);
}
