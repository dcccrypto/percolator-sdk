/** A simulation that says yes where the program says no sends a user into a transaction that fails: each refusal here is asked of both. */
import { describe, expect, it } from "vitest";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { World, haveElfs, U, PRICE, type Sent } from "./world.js";
import {
  createDexIxs, passedMarkets, propAmmQuote, propAmmUpdate, setPortfolioMatcher, simulateRefresh, simulateTakeover, simulateTrade, simulateTradeWithPropAmm, takeover, trade, tradeWithMatcher,
  type MatcherOrder, type Result,
} from "../../src/index.js";

/** what Core says, and what the simulation says, are the same refusal */
const both = (sent: Sent, sim: Result<object>, code: number | null, what = "") => {
  expect([sent.ok, sent.code], `${what} program`).toEqual([false, code]);
  expect(sim, `${what} simulation`).toMatchObject({ ok: false, code });
};

async function table() {
  const w = new World(), m = w.addMarket("SOL"), a = await w.trader(5_000n * U), b = await w.trader(5_000n * U), maker = await w.addMaker(100_000n * U), core = w.programs.percolator;
  const state = () => ({ markets: w.allMarkets(), slot: w.slot });
  return {
    w, m, a, b, maker,
    /** Op 23 with the maker, sent and simulated */
    ask: (orders: MatcherOrder[]) => [
      w.send([tradeWithMatcher(core, { dex: w.dex.publicKey, takerPortfolio: a.portfolio, taker: a.kp.publicKey, makerPortfolio: maker.trader.portfolio, matcherProgram: w.programs.propAmm, matcherCtx: maker.ctx.publicKey, orders })], [a.kp]),
      simulateTradeWithPropAmm({ taker: w.portfolio(a.portfolio), maker: w.portfolio(maker.trader.portfolio), ctx: w.makerCtx(), ...state(), orders }),
    ] as const,
    /** Op 11, sent and simulated */
    agree: (buyer: PublicKey, seller: PublicKey, signers: Keypair[], orders: { market: PublicKey; qty: bigint }[]) => [
      w.send([trade(core, { dex: w.dex.publicKey, buyerPortfolio: buyer, sellerPortfolio: seller, buyer: signers[0].publicKey, seller: signers.at(-1)!.publicKey, orders })], signers),
      simulateTrade({ buyer: w.portfolio(buyer), seller: w.portfolio(seller), ...state(), orders }),
    ] as const,
  };
}
const second = async (w: World, kp: Keypair) => {
  const p = Keypair.generate();
  w.send(await w.client.createPortfolio({ owner: kp.publicKey, portfolio: p.publicKey }), [kp, p]).must();
  return p.publicKey;
};

describe.skipIf(!haveElfs)("trades that the program refuses", () => {
  it("nothing is traded: the maker is asked all the same", async () => {
    const { w, m, maker, ask } = await table();
    both(...ask([{ market: m.key, qty: 0n }]), null, "no quantity");
    w.send([propAmmUpdate(w.programs.propAmm, { ctx: maker.ctx.publicKey, owner: maker.trader.kp.publicKey, paused: true, halfSpreadBps: 10n, impactBps: 1n, maxFillQty: 100n * U })], [maker.trader.kp]).must();
    both(...ask([{ market: m.key, qty: 0n }]), null, "no quantity, paused");
    both(...ask([{ market: m.key, qty: U, buy: true, limit: 2n * PRICE }]), 200, "paused");
  });
  it("one owner on both sides, or one market twice", async () => {
    const { w, m, a, b, agree } = await table(), own = await second(w, a.kp);
    both(...agree(a.portfolio, own, [a.kp], [{ market: m.key, qty: U }]), null, "own portfolio");
    both(...agree(a.portfolio, b.portfolio, [a.kp, b.kp], [{ market: m.key, qty: U }, { market: m.key, qty: U }]), null, "twice");
    expect(agree(a.portfolio, b.portfolio, [a.kp, b.kp], [{ market: m.key, qty: U }]).map((x) => x.ok)).toEqual([true, true]);
  });
  it("a maker that names no matcher any more", async () => {
    const { w, m, maker, ask } = await table();
    expect(ask([{ market: m.key, qty: U, buy: true, limit: 2n * PRICE }]).map((x) => x.ok)).toEqual([true, true]);
    w.send([setPortfolioMatcher(w.programs.percolator, { portfolio: maker.trader.portfolio, owner: maker.trader.kp.publicKey, matcherCtx: null })], [maker.trader.kp]).must();
    both(...ask([{ market: m.key, qty: U, buy: true, limit: 2n * PRICE }]), null);
  });
  it("settings that give no sound price", async () => {
    const { w, m, maker, ask } = await table(), good = w.data(maker.ctx.publicKey), order = [{ market: m.key, qty: U, buy: true, limit: 2n * PRICE }];
    const U64 = (1n << 64n) - 1n, now = w.makerCtx();
    // found by their value, so that the test does not repeat the layout
    const at = (v: bigint) => { const x = Buffer.alloc(8); x.writeBigUInt64LE(v); return good.indexOf(x, 40); };
    for (const [what, field, v] of [["half spread", now.halfSpreadBps, 10_001n], ["no quantity", now.maxFillQty, 0n], ["price over a u64", now.maxFillQty, U64]] as const) {
      const d = Buffer.from(good); d.writeBigUInt64LE(v, at(field));
      w.setData(maker.ctx.publicKey, w.programs.propAmm, d);
      both(...ask(order), 103, what);
      expect(() => propAmmQuote(w.makerCtx(), [{ marketId: m.id, takerBuys: true, qty: U, mark: PRICE, bandBps: 500n }]), what).toThrow(/103/);
    }
    w.setData(maker.ctx.publicKey, w.programs.propAmm, good);
    expect(ask(order).map((x) => x.ok)).toEqual([true, true]);
  });
  it("a place that names another market number", async () => {
    const { w, m, a, b, agree } = await table();
    expect(agree(a.portfolio, b.portfolio, [a.kp, b.kp], [{ market: m.key, qty: U }])[0].ok).toBe(true);
    const renumbered = new Map([[m.key.toBase58(), { ...w.market(m.key), marketId: 99n }]]);
    expect(simulateRefresh(w.portfolio(a.portfolio), renumbered, w.slot)).toMatchObject({ ok: false, code: 125 });
  });
  it("a market of another dex", async () => {
    const { w, m, a, b, agree } = await table();
    agree(a.portfolio, b.portfolio, [a.kp, b.kp], [{ market: m.key, qty: U }])[0].must();
    const other = new Map([[m.key.toBase58(), { ...w.market(m.key), dex: Keypair.generate().publicKey }]]);
    expect(simulateRefresh(w.portfolio(a.portfolio), other, w.slot)).toMatchObject({ ok: false, code: null });
  });
  it("two markets with an old price are ordered: the first one is named", async () => {
    const { w, m, a, b, agree } = await table(), n = w.addMarket("SECOND"), orders = [m, n].map((x) => ({ market: x.key, qty: U }));
    agree(a.portfolio, b.portfolio, [a.kp, b.kp], orders)[0].must();
    w.warp(2_000n);
    // the buyer opens; then the buyer only closes, and it is the seller who opens
    for (const [buyer, seller, who] of [[a, b, "buyer"], [b, a, "seller"]] as const) {
      const other = who === "seller" ? await w.trader(5_000n * U) : seller;
      const [sent, sim] = agree(buyer.portfolio, other.portfolio, [buyer.kp, other.kp], orders);
      both(sent, sim, 106, who);
      expect(sim).toMatchObject({ reason: expect.stringContaining(who) });
      expect(!sim.ok && sim.market?.toBase58(), who).toBe(m.key.toBase58());
    }
  });
  it("a portfolio of another dex", async () => {
    const { w, m, a, agree } = await table(), dex2 = Keypair.generate(), core = w.programs.percolator;
    w.send(createDexIxs(core, { dex: dex2.publicKey, payer: w.payer.publicKey, mint: w.mint.publicKey }), [dex2]).must();
    const c = await w.trader(0n), d = w.data(c.portfolio); dex2.publicKey.toBuffer().copy(d, 8); w.setData(c.portfolio, core, d);
    both(...agree(a.portfolio, c.portfolio, [a.kp, c.kp], [{ market: m.key, qty: U }]), null, "another dex");
  });
  it("more than sixteen markets is a refusal, not a crash of the preview", async () => {
    const { w, a, b } = await table();
    for (let i = 0; i < 16; i++) w.addMarket(`M${i}`);
    const orders = [...w.markets].map((x) => ({ market: x.key, qty: 0n }));
    expect(simulateTrade({ buyer: w.portfolio(a.portfolio), seller: w.portfolio(b.portfolio), markets: w.allMarkets(), slot: w.slot, orders })).toMatchObject({ ok: false, code: null, reason: "too many markets for one call" });
  });
});

describe.skipIf(!haveElfs)("takeovers that the program refuses", () => {
  it("a loser without a position there is healthy (116); one's own other portfolio may take over like anybody", async () => {
    const { w, m, a, b } = await table(), core = w.programs.percolator;
    const go = (loser: PublicKey, taker: PublicKey, kp: Keypair) => {
      const x = w.portfolio(loser), y = loser.equals(taker) ? x : w.portfolio(taker), markets = passedMarkets([x, y], [{ market: m.key, marketId: m.id }]).map((x) => x.market);
      const sim = simulateTakeover({ loser: x, taker: y, markets: w.allMarkets(), slot: w.slot, market: m.key, contracts: U });
      return [w.send([takeover(core, { dex: w.dex.publicKey, loserPortfolio: loser, takerPortfolio: taker, taker: kp.publicKey, markets, market: m.key, contracts: U })], [kp]), sim] as const;
    };
    both(...go(a.portfolio, b.portfolio, b.kp), 116, "no position");
    both(...go(a.portfolio, await second(w, a.kp), a.kp), 116, "same owner, no position");
    both(...go(a.portfolio, a.portfolio, a.kp), null, "itself");
  });
});
