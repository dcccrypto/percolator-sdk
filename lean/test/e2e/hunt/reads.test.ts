/** Hunt A: what LeanClient shows / accepts, against the compiled programs. Each case: a control (green) and the claim (red = bug). */
import { describe, expect, it } from "vitest";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { World, haveElfs, U, PRICE } from "../world.js";
import {
  LeanClient, closeMarket, resolveMarket, startWindDown, setPortfolioMatcher, propAmmUpdate, realizeFlatLegs, explainLeanError, updateOracle,
  createPropAmmAccount, propAmmInit, deriveInsPool, insInitPool,
} from "../../../src/index.js";

const gone = (w: World, key: PublicKey) => w.send([startWindDown(w.programs.percolator, { market: key }), resolveMarket(w.programs.percolator, { market: key }), closeMarket(w.programs.percolator, { market: key, rentTo: w.admin.publicKey })]);

describe.skipIf(!haveElfs)("A reads", () => {
  it("A1 control: getMarkets with all markets alive", async () => {
    const w = new World(); w.addMarket("SOL"); w.addMarket("NEW", { maxStaleness: 10n });
    expect(Object.keys(await w.client.getMarkets()).sort()).toEqual(["NEW", "SOL"]);
  });
  it("A1 a stranger closes one stale empty market: the other markets still show", async () => {
    const w = new World(); w.addMarket("SOL"); const x = w.addMarket("NEW", { maxStaleness: 10n });
    const client = w.client; w.warp(30n);
    gone(w, x.key).must(); // nobody's signature but the fee payer's
    const ms = await client.getMarkets(); expect(ms.SOL.market.markPrice).toBe(PRICE);
  });
  it("A2 getMarket(s) of a market closed and made again (same dex) is not shown as the manifest's market", async () => {
    const w = new World(), kp = Keypair.generate(), old = w.addMarket("SOL", { maxStaleness: 10n }, PRICE, kp), client = w.client;
    expect((await client.getMarket("SOL")).market.tradeFeeBps).toBe(10n); // control
    w.warp(30n); gone(w, old.key).must(); w.addMarket("SOL2", { tradeFeeBps: 100n }, 7n * U, kp);
    await expect(client.getMarket("SOL"), "getMarket").rejects.toThrow();
  });
  it("A2b the same through getMarkets", async () => {
    const w = new World(), kp = Keypair.generate(), old = w.addMarket("SOL", { maxStaleness: 10n }, PRICE, kp), client = w.client;
    w.warp(30n); gone(w, old.key).must(); w.addMarket("SOL2", { tradeFeeBps: 100n }, 7n * U, kp);
    await expect(client.getMarkets()).rejects.toThrow();
  });

  // preview against the chain
  const setup = async () => {
    const w = new World(), m = w.addMarket("SOL", { maxStaleness: 100_000n }), alice = await w.trader(10_000n * U); await w.addMaker(1_000_000n * U);
    const order = { portfolio: alice.portfolio, taker: alice.kp.publicKey, symbol: "SOL", side: "long" as const, qty: U };
    const both = async (o = order, client = w.client) => {
      const p = await client.previewTrade(o).then((x) => (x.result.ok ? "ok" : `no ${x.result.code}`), (e) => `throws ${e.message}`);
      const s = await client.openPosition(o).then((ixs) => { const r = w.send(ixs, [alice.kp]); return r.ok ? "ok" : `no ${r.code}`; }, (e) => `throws ${e.message}`);
      return { p, s };
    };
    return { w, m, alice, order, both };
  };
  it("A3 control: preview and chain agree on a plain order", async () => { const { both } = await setup(); expect(await both()).toEqual({ p: "ok", s: "ok" }); });
  it("A3 the maker took its matcher away: preview says no", async () => {
    const { w, both } = await setup();
    w.send([setPortfolioMatcher(w.programs.percolator, { portfolio: w.maker!.trader.portfolio, owner: w.maker!.trader.kp.publicKey, matcherCtx: null })], [w.maker!.trader.kp]).must();
    const { p, s } = await both(); expect(s).not.toBe("ok"); expect(p, `chain: ${s}`).not.toBe("ok");
  });
  it("A4 a broke taker (its own refresh is refused): preview says no", async () => {
    const { w, m, both } = await setup();
    const poor = await w.trader(110n * U), o = { portfolio: poor.portfolio, taker: poor.kp.publicKey, symbol: "SOL", side: "long" as const, qty: 10n * U };
    w.send(await w.client.openPosition(o), [poor.kp]).must(); w.walkPrice(m, 85n * U);
    const pre = await w.client.previewTrade({ ...o, side: "short", qty: U }), r = w.send(await w.client.openPosition({ ...o, side: "short", qty: U }), [poor.kp]);
    expect(r.ok).toBe(false); expect(pre.result.ok, `chain ${r.code}; preview ${JSON.stringify(pre.result.ok ? "ok" : pre.result.code)}`).toBe(false);
    void both;
  });
  it("A5 the maker trades with itself: preview says no", async () => {
    const { w } = await setup(), mk = w.maker!.trader, o = { portfolio: mk.portfolio, taker: mk.kp.publicKey, symbol: "SOL", side: "long" as const, qty: U };
    const r = w.send(await w.client.openPosition(o), [mk.kp]); expect(r.ok).toBe(false);
    expect((await w.client.previewTrade(o)).result.ok, `chain ${r.code}`).toBe(false);
  });
  it("A6 maker settings owned by somebody else are not shown", async () => {
    const { w, order } = await setup(), d = w.deployment(), fake = Keypair.generate().publicKey;
    expect((await w.client.getMakerCtx("SOL")).halfSpreadBps).toBe(10n);
    w.setData(fake, Keypair.generate().publicKey, w.data(w.maker!.ctx.publicKey));
    const c = new LeanClient(w.connection(), { ...d, maker: { ...d.maker!, ctx: fake } });
    await expect(c.previewTrade(order)).rejects.toThrow();
  });

  // error texts
  const kinds = (w: World) => ({ [w.programs.percolator.toBase58()]: "core" as const, [w.programs.propAmm.toBase58()]: "matcher" as const });
  const line = (w: World, logs: string) => explainLeanError(kinds(w), logs.split("\n")).line;
  it("A7 a price past the limit is told as a price, not as a bad argument", async () => {
    const { w, alice, order } = await setup(), ixs = await w.client.openPosition(order);
    w.send([propAmmUpdate(w.programs.propAmm, { ctx: w.maker!.ctx.publicKey, owner: w.maker!.trader.kp.publicKey, paused: false, halfSpreadBps: 150n, impactBps: 1n, maxFillQty: 1_000n * U })], [w.maker!.trader.kp]).must();
    const r = w.send(ixs, [alice.kp]); expect(r.ok).toBe(false);
    const l = line(w, r.logs); console.log("A7:", l); expect(l).toMatch(/price|limit/i);
  });
  it("A8 the maker has no margin left: the text does not tell the taker that its own margin is short", async () => {
    const w = new World(); w.addMarket("SOL"); const alice = await w.trader(100_000n * U); await w.addMaker(100n * U);
    const r = w.send(await w.client.openPosition({ portfolio: alice.portfolio, taker: alice.kp.publicKey, symbol: "SOL", side: "long", qty: 100n * U }), [alice.kp]); expect(r.ok).toBe(false);
    const l = line(w, r.logs); console.log("A8:", r.code, l);
    const pre = await w.client.previewTrade({ portfolio: alice.portfolio, symbol: "SOL", side: "long", qty: 100n * U }); console.log("A8 preview:", pre.result.ok ? "ok" : pre.result);
    expect(l).toMatch(/maker/i);
  });

  // the pool reads
  it("A9 a pool of the other kind or of another market is not used", async () => {
    const w = new World(), module = w.programs.insuranceModule, a = Keypair.generate(), b = Keypair.generate();
    const pa = deriveInsPool(module, a.publicKey, 0n, 20n, 0)[0], pb = deriveInsPool(module, b.publicKey, 0n, 20n, 0)[0];
    w.addMarket("AAA", { insuranceAuth: pa }, PRICE, a); w.addMarket("BBB", { insuranceAuth: pb }, PRICE, b);
    for (const m of [a, b]) w.send([insInitPool(module, { payer: w.payer.publicKey, market: m.publicKey, dex: w.dex.publicKey, quoteMint: w.mint.publicKey, percolatorProgram: w.programs.percolator, cooldownSlots: 0n, withdrawDelaySlots: 20n })]).must();
    const d = w.deployment(), who = Keypair.generate(), receipt = Keypair.generate(); w.fund(who.publicKey); const source = w.tokenAccount(who.publicKey, 100n * U);
    const dep = (insPool: PublicKey) => new LeanClient(w.connection(), { ...d, markets: { AAA: { ...d.markets.AAA, insPool } } }).poolDeposit({ symbol: "AAA", kind: "insurance", owner: who.publicKey, receipt: receipt.publicKey, freshReceipt: true, sourceToken: source, amount: 100n * U, minShares: 1n });
    const wrong = await dep(pb).then((ixs) => w.send(ixs, [who, receipt]), (e) => e as Error);
    console.log("A9 wrong pool:", wrong instanceof Error ? `throws ${wrong.message}` : wrong.ok ? "LANDED" : `chain refused ${wrong.code}`);
    expect(wrong instanceof Error || !wrong.ok).toBe(true);
    const r = w.send(await dep(pa), [who, receipt]); expect(r.ok, r.logs).toBe(true);
  });
  it("A10 realizeFlatLegs of an account that only looks like a portfolio", async () => {
    const { w, alice } = await setup(), fake = Keypair.generate().publicKey, d = w.data(alice.portfolio);
    expect(await realizeFlatLegs(w.connection(), alice.portfolio, { percolator: w.programs.percolator })).toEqual([]);
    w.setData(fake, Keypair.generate().publicKey, d);
    await realizeFlatLegs(w.connection(), fake, { percolator: w.programs.percolator }).then((x) => console.log("A10 accepts a foreign account:", x.length), (e) => console.log("A10 throws", e.message));
  });
  void SystemProgram; void updateOracle; void createPropAmmAccount; void propAmmInit;
});
