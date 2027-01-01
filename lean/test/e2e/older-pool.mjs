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
