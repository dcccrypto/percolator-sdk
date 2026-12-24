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
  const gate = await riskExit.openGate(connection, pool);
  if (gate.refusal) throw new Error(gate.text); // for example: the price is catching up, try again in a few seconds

  // an account for trading, and money in it. 1 USDC, 1 contract and a price of 1 are all 1_000_000n
  const account = Keypair.generate(), usdc = getAssociatedTokenAddressSync(client.deployment.quoteMint, me);
  await send([
    ...(await client.createPortfolio({ owner: me, portfolio: account.publicKey })),
    ...(await client.deposit({ portfolio: account.publicKey, depositor: me, sourceToken: usdc, amount: 100_000_000n })),
  ], account);
  log(`your trading account: ${account.publicKey.toBase58()}`); // client.findPortfolios({ owner: me }) finds it again

  // open: buy contracts for about 20 USDC. The worst price taken is what the pool may ask on top of the price of now, and 1 % for a price that moves
  const qty = (20_000_000n * 1_000_000n) / gate.mark, limitPx = (gate.mark * (10_000n + gate.maxCostBps + 100n)) / 10_000n + 1n;
  await send(await riskExit.buildTrade(connection, { ...pool, takerPortfolio: account.publicKey, takerOwner: me, buys: true, qty, limitPx }));
  const [position] = await client.getPositions(account.publicKey);
  log(`open: ${position.side} ${Number(position.size) / 1e6} contracts, worth ${Number(position.notional) / 1e6}`);

  // close all of it. `rest` above 0 = one more order is needed for what was not opened with this pool
  for (let rest = 1n; rest > 0n; ) {
    const exit = await riskExit.buildExit(connection, { ...pool, holderPortfolio: account.publicKey, holderOwner: me });
    if (exit.steps.some((step) => step.op === "windDown")) throw new Error("the price is too old: closing now would end this market for everybody. Wait for a new price");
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
