/** Hunt B: does what the client builds fit into one transaction, in bytes and in the compute limit `sendIxs` sets (1,000,000)? */
import { describe, expect, it } from "vitest";
import { Transaction, type Keypair, type TransactionInstruction } from "@solana/web3.js";
import { World, haveElfs, U, type Trader } from "../world.js";
import { LeanClient, buildLegacyTx, trade, passedMarkets, propAmmInit, refreshPortfolio, marketsOf } from "../../../src/index.js";

/** bytes on the wire when the owner pays, as a wallet sends it */
const wire = (w: World, ixs: TransactionInstruction[], payer: Keypair): number | string => {
  const tx: Transaction = buildLegacyTx(ixs, { payer: payer.publicKey, blockhash: w.svm.latestBlockhash() });
  try { const n = tx.compileMessage().serialize().length; return n + 1 + 64 * tx.signatures.length; } catch (e) { return String((e as Error).message); }
};
async function world(takerN: number, makerN: number, shared: number) {
  const w = new World(), n = takerN + makerN - shared;
  for (let i = 0; i < n; i++) w.addMarket(`M${i}`, { maxStaleness: 100_000n });
  await w.addMaker(1_000_000n * U); // knows markets 0..7
  const other = await w.trader(1_000_000n * U), alice = await w.trader(1_000_000n * U), mk = w.maker!.trader;
  const p2p = (a: Trader, i: number) => {
    const m = w.markets[i], P = [w.portfolio(a.portfolio), w.portfolio(other.portfolio)], ps = passedMarkets(P, [{ market: m.key, marketId: m.id }]);
    const f = [a, other].filter((t) => w.portfolio(t.portfolio).legs.length).map((t) => refreshPortfolio(w.programs.percolator, { dex: w.dex.publicKey, portfolio: t.portfolio, markets: marketsOf(w.portfolio(t.portfolio)).map((x) => x.market) }));
    w.send([...f, trade(w.programs.percolator, { dex: w.dex.publicKey, buyerPortfolio: a.portfolio, sellerPortfolio: other.portfolio, buyer: a.kp.publicKey, seller: other.kp.publicKey, orders: ps.map((x) => ({ market: x.market, qty: x.market.equals(m.key) ? U : 0n, price: 0n })) })], [a.kp, other.kp]).must();
  };
  return { w, alice, mk, other, p2p };
}
describe.skipIf(!haveElfs)("B size and compute", () => {
  for (const [t, m] of [[1, 1], [4, 4], [8, 8], [5, 8], [8, 4]] as const) it(`B1 close with the taker in ${t} markets and the maker in ${m}, as many shared as can be`, async () => {
    const { w, alice } = await world(8, 8, 8);
    // positions through the maker: taker in 0..t-1; another taker makes the maker's other places
    const bob = await w.trader(1_000_000n * U);
    for (let i = 0; i < t; i++) w.send(await w.client.openPosition({ portfolio: alice.portfolio, taker: alice.kp.publicKey, symbol: `M${i}`, side: "long", qty: U }), [alice.kp]).must();
    for (let i = t; i < m; i++) w.send(await w.client.openPosition({ portfolio: bob.portfolio, taker: bob.kp.publicKey, symbol: `M${i}`, side: "long", qty: U }), [bob.kp]).must();
    for (const x of w.markets) w.price(x, 100n * U + 1000n);
    const ixs = await w.client.closePosition({ portfolio: alice.portfolio, taker: alice.kp.publicKey, symbol: "M0" }), bytes = wire(w, ixs, alice.kp), r = w.send(ixs, [alice.kp]);
    console.log(`B1 taker ${t} maker ${w.portfolio(w.maker!.trader.portfolio).legs.length} shared: ${bytes} B, ${r.units} CU, ${r.ok ? "landed" : r.logs.slice(0, 300)}`);
    expect(r.ok).toBe(true); expect(typeof bytes === "number" && bytes <= 1232).toBe(true); expect(Number(r.units)).toBeLessThan(1_000_000);
  });
  /** the maker sits in M0..M7; the taker holds `shared` of these and 8-shared of its own, got in Core from other people */
  for (const shared of [7, 5, 4, 3, 2, 1]) it(`B2 close of M0, taker in 8 markets, ${shared} of them the maker's`, async () => {
    const { w, alice } = await world(8, 8, shared), bob = await w.trader(1_000_000n * U);
    for (let i = 0; i < shared; i++) w.send(await w.client.openPosition({ portfolio: alice.portfolio, taker: alice.kp.publicKey, symbol: `M${i}`, side: "long", qty: U }), [alice.kp]).must();
    for (let i = shared; i < 8; i++) w.send(await w.client.openPosition({ portfolio: bob.portfolio, taker: bob.kp.publicKey, symbol: `M${i}`, side: "long", qty: U }), [bob.kp]).must();
    for (let i = 8; i < 16 - shared; i++) {
      const o = await w.trader(1_000n * U), m = w.markets[i], ps = passedMarkets([w.portfolio(alice.portfolio)], [{ market: m.key, marketId: m.id }]);
      w.send([refreshPortfolio(w.programs.percolator, { dex: w.dex.publicKey, portfolio: alice.portfolio, markets: marketsOf(w.portfolio(alice.portfolio)).map((x) => x.market) }),
        trade(w.programs.percolator, { dex: w.dex.publicKey, buyerPortfolio: alice.portfolio, sellerPortfolio: o.portfolio, buyer: alice.kp.publicKey, seller: o.kp.publicKey, orders: ps.map((x) => ({ market: x.market, qty: x.market.equals(m.key) ? U : 0n, price: 0n })) })], [alice.kp, o.kp]).must();
    }
    for (const x of w.markets) w.price(x, 100n * U + 1000n);
    const ixs = await w.client.closePosition({ portfolio: alice.portfolio, taker: alice.kp.publicKey, symbol: "M0" }), bytes = wire(w, ixs, alice.kp);
    const tx = buildLegacyTx(ixs, { payer: alice.kp.publicKey, blockhash: w.svm.latestBlockhash() }); tx.sign(alice.kp); // as a wallet sends it: its owner pays
    const s = w.sendSigned(tx), r = `${s.units} CU, ${s.ok ? "landed" : s.logs.slice(0, 200)}`;
    console.log(`B2 shared ${shared}: ${w.portfolio(alice.portfolio).legs.length}+${w.portfolio(w.maker!.trader.portfolio).legs.length} places, wallet tx ${bytes} B (limit 1232); ${r}`);
    expect(typeof bytes === "number" && bytes <= 1232, `${bytes}`).toBe(true); expect(r).toMatch(/landed/);
  });
});
void LeanClient; void propAmmInit;
