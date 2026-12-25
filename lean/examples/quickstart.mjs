// node quickstart.mjs <rpc url> <manifest.json> <wallet.json> [symbol]        (Node 22 or newer)
// Reads a market, puts 100 USDC in, buys for about 20, closes, and takes the money out again. The wallet needs some SOL for fees and 100 of the network's USDC.
// If it stops half way, it says why. Run it again: it finds your trading account, closes what is open and takes the money out.
import { readFileSync } from "node:fs";
import { Connection, Keypair } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { CompanionClient, LeanClient, companions, companionsFromManifest, customErrorCode, deploymentFromManifest, describeCompanionError, explainLeanError, sendIxs } from "@percolator/lean";

const { poolOrders, orderErrorText } = companions;
// What a pool may ask on top of the price is chosen by whoever made the pool. Above 5 % this program does not trade
const MAX_COST_BPS = 500n;
/** a refusal in words: of the price servers, of an add-on program, or of Core */
const words = (code) => orderErrorText(code) ?? describeCompanionError(Number(code))?.name ?? explainLeanError({}, null, `custom program error: 0x${Number(code).toString(16)}`).line;
const why = (e) => (customErrorCode(e) === null ? e.message : words(customErrorCode(e)));

export async function quickstart(connection, manifest, wallet, symbol, log = console.log) {
  const me = wallet.publicKey, send = (ixs, ...signers) => sendIxs(connection, wallet, ixs, signers), usd = (x) => Number(x) / 1e6;

  // connect: which programs, accounts and price servers there are comes from the manifest
  const client = new LeanClient(connection, deploymentFromManifest(manifest)), usdc = getAssociatedTokenAddressSync(client.deployment.quoteMint, me);
  const addons = new CompanionClient(connection, companionsFromManifest(manifest));

  // read a market, and the pool that takes the other side of every trade in it
  const { address, market } = await client.getMarket(symbol);
  const pool = await addons.getRiskPool(address, client.coreKeys);
  if (!pool) throw new Error(`${symbol} has no pool`);
  log(`${symbol}: price ${usd(market.markPrice)}, open interest ${usd(market.oiLong)} contracts`);

  // your seat in this pool: it owns your trading account there. Only your wallet can take money out of it
  let seat = await poolOrders.readSeat(connection, pool, me), refused = null, amount = 0n;
  const servers = await poolOrders.OrderServers.connect(addons.deployment.orderServers, pool);
  try {
    if (!seat) {
      // the cost, before any money moves
      const costBps = pool.riskCfg.spreadBps + pool.riskCfg.utilMaxBps, percent = Number(costBps) / 100;
      if (costBps > MAX_COST_BPS) throw new Error(`this pool may ask up to ${percent} % on top of the price: too much`);
      const { minUsd } = await servers.look();
      if (minUsd > 20_000_000n) throw new Error(`the smallest order here is ${usd(minUsd)} USDC`);

      const has = await connection.getTokenAccountBalance(usdc).then((b) => BigInt(b.value.amount), () => 0n);
      if (has < 100_000_000n) throw new Error(`the wallet has ${usd(has)} USDC (${client.deployment.quoteMint.toBase58()}), 100 are needed`);

      // seat, trading account and 100 USDC in it: one transaction
      const account = Keypair.generate();
      await send([
        ...poolOrders.newSeatIxs(pool, { wallet: me, portfolio: account.publicKey }),
        ...(await client.deposit({ portfolio: account.publicKey, depositor: me, sourceToken: usdc, amount: 100_000_000n })),
      ], account);
      seat = await poolOrders.readSeat(connection, pool, me);
      log(`your trading account: ${account.publicKey.toBase58()}, with 100 USDC in it`);

      // open for about 20 USDC. An order is signed, not sent as a transaction: the servers put the next price to it and send it. That price is at most 1 %
      // from the market's (ORDER_GAP); on top of it comes the pool's cut. Refused because the price moved = nothing was bought: look again, twice at most
      for (let tries = 3; tries > 0; tries--) {
        const { market: { markPrice } } = await client.getMarket(symbol), qty = (20_000_000n * 1_000_000n) / markPrice; // 1 USDC, 1 contract and a price of 1 are all 1_000_000n
        const worst = (markPrice * (10_000n + poolOrders.ORDER_GAP) * (10_000n + costBps)) / 100_000_000n + 1n;
        log(`buying ${usd(qty)} contracts at about ${usd(markPrice)}: the pool asks at most ${percent} % on top, the worst price taken is ${usd(worst)}`);
        const order = await servers.send(connection, { wallet: me, key: wallet, buys: true, qty, worst });
        refused = order.filled ? null : words(order.code);
        if (order.filled) log(`bought at ${usd(order.px)}`);
        if (order.filled || !["worst", "far", "late", "busy", "price"].includes(order.code)) break;
      }
    }

    // close all of it. What was opened with the pool goes back at the price, without a cut
    const position = (await client.getPositions(seat.portfolio)).find((p) => p.market.equals(address));
    if (position) {
      const long = position.side === "long", { market: { markPrice } } = await client.getMarket(symbol);
      log(`open: ${position.side} ${usd(position.size)} contracts, worth ${usd(position.notional)}`);
      const order = await servers.send(connection, { wallet: me, key: wallet, buys: !long, qty: poolOrders.ALL, reduceOnly: true, worst: (markPrice * (long ? 95n : 105n)) / 100n });
      if (!order.filled) throw new Error(`not closed: ${words(order.code)}`);
      log(`closed at ${usd(order.px)}`);
    }

    // take out all that is free now. A gain is paid out of what the losing side has paid in, so a part of it can come later: then the seat stays
    const withdrawable = await client.getWithdrawable(seat.portfolio), { legs } = await client.getPortfolio(seat.portfolio);
    amount = withdrawable.amount;
    if (amount > 0n) await send(poolOrders.seatWithdraw(pool, { ...(await client.vaultAccounts()), wallet: me, portfolio: seat.portfolio, holds: legs.length > 0, dest: usdc, tokenProgram: TOKEN_PROGRAM_ID, amount }));
    log(`${usd(amount)} USDC back in the wallet`);
    const rest = await client.getPortfolio(seat.portfolio);
    if (!rest.legs.length && rest.capital === 0n) await send([poolOrders.closeSeat(pool, { wallet: me, portfolio: seat.portfolio })]); // empty: its rent comes back too
  } catch (e) {
    throw new Error(seat ? `${why(e)}. Your money is in the trading account ${seat.portfolio.toBase58()}: run this program again` : why(e), { cause: e });
  } finally { servers.close(); }
  if (refused) throw new Error(`the order was not filled, and the money is back in the wallet: ${refused}`);
  return { account: seat.portfolio, amount };
}

if (process.argv[1]?.endsWith("quickstart.mjs")) {
  const [rpc, manifest, wallet, symbol] = process.argv.slice(2), json = (f) => JSON.parse(readFileSync(f, "utf8")), m = json(manifest);
  await quickstart(new Connection(rpc, "confirmed"), m, Keypair.fromSecretKey(Uint8Array.from(json(wallet))), symbol ?? Object.keys(m.markets)[0]);
}
