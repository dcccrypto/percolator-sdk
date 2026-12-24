/** What a caller of LeanClient asks to be protected by is held against him by the real programs, or this fails. */
import { describe, expect, it } from "vitest";
import { Keypair, type TransactionInstruction } from "@solana/web3.js";
import { World, haveElfs, U, PRICE } from "./world.js";
import {
  LeanClient, LegOff, MAX_PRICE, MktOff, PflOff, SIDE, STATUS, closeMarket, createDexIxs, createMarketIxs, decodeMatcherOrders, deriveInsPool, insInitPool, parseModuleInsReceipt, propAmmUpdate, resolveMarket, startWindDown,
} from "../../src/index.js";

async function trading() {
  const w = new World();
  w.addMarket("SOL");
  const alice = await w.trader(10_000n * U);
  await w.addMaker(1_000_000n * U);
  const size = () => { const l = w.portfolio(alice.portfolio).legs.find((x) => x.side !== 0); return l ? (l.sideName === "long" ? l.rawBasis : -l.rawBasis) : 0n; };
  const who = { portfolio: alice.portfolio, taker: alice.kp.publicKey, symbol: "SOL" };
  return { w, alice, who, size };
}

describe.skipIf(!haveElfs)("LeanClient's protections reach the program", () => {
  it("the limit of an opening order, both sides", async () => {
    const { w, alice, who, size } = await trading();
    for (const [side, limitPrice] of [["long", 1n], ["short", 1_000n * PRICE]] as const) {
      expect(w.send(await w.client.openPosition({ ...who, side, qty: 10n * U, limitPrice }), [alice.kp]).ok, side).toBe(false);
    }
    expect(size()).toBe(0n);
  });

  it("a limit of 0 or less is refused, not read as any price", async () => {
    const { w, who } = await trading();
    for (const limitPrice of [0n, -5n]) for (const side of ["long", "short"] as const) {
      await expect(w.client.openPosition({ ...who, side, qty: U, limitPrice })).rejects.toThrow(/limitPrice/);
      await expect(w.client.previewTrade({ portfolio: who.portfolio, symbol: "SOL", side, qty: U, limitPrice })).rejects.toThrow(/limitPrice/);
    }
  });

  it("the limit of a close", async () => {
    const { w, alice, who, size } = await trading();
    w.send(await w.client.openPosition({ ...who, side: "long", qty: 10n * U }), [alice.kp]).must();
    expect(w.send(await w.client.closePosition({ ...who, limitPrice: 1_000n * PRICE }), [alice.kp]).ok).toBe(false);
    expect(size()).toBe(10n * U);
  });

  it("a close that lands after the position shrank does not open the other side", async () => {
    const { w, alice, who, size } = await trading();
    w.send(await w.client.openPosition({ ...who, side: "long", qty: 50n * U }), [alice.kp]).must();
    const late = await w.client.closePosition(who); // all 50
    w.send(await w.client.closePosition({ ...who, qty: 30n * U }), [alice.kp]).must();
    w.send(late, [alice.kp]);
    expect(size()).toBeGreaterThanOrEqual(0n);
  });

  it("the default limit is 1 % from the price shown, and the program holds it", async () => {
    const { w, alice, who, size } = await trading(), at = w.market(w.markets[0].key), shown = async (side: "long" | "short") => (await w.client.previewTrade({ portfolio: who.portfolio, symbol: "SOL", side, qty: 10n * U })).price;
    const limitOf = (ixs: TransactionInstruction[]) => decodeMatcherOrders(ixs[ixs.length - 1])!.find((o) => o.market.equals(w.markets[0].key))!.limit;
    const [up, down] = [await shown("long"), await shown("short")];
    expect(up > at.markPrice && down < at.markPrice).toBe(true);
    const buy = await w.client.openPosition({ ...who, side: "long", qty: 10n * U }), sell = await w.client.openPosition({ ...who, side: "short", qty: 10n * U });
    expect([limitOf(buy), limitOf(sell)]).toEqual([up + up / 100n, down - down / 100n]);
    const spread = (halfSpreadBps: bigint) => w.send([propAmmUpdate(w.programs.propAmm, { ctx: w.maker!.ctx.publicKey, owner: w.maker!.trader.kp.publicKey, paused: false, halfSpreadBps, impactBps: 1n, maxFillQty: 1_000n * U })], [w.maker!.trader.kp]).must();
    spread(150n); // the maker's price moves by 1.4 % after the user looked
    expect(w.send(buy, [alice.kp]).ok).toBe(false);
    expect(w.send(sell, [alice.kp]).ok).toBe(false);
    expect(size()).toBe(0n);
    spread(90n); // by 0.8 %
    w.send(buy, [alice.kp]).must();
    expect(size()).toBe(10n * U);
  });

  it("the default limit holds for a close too; 1n and MAX_PRICE get out at any price", async () => {
    for (const [side, atAnyPrice] of [["long", 1n], ["short", MAX_PRICE]] as const) {
      const { w, alice, who, size } = await trading();
      w.send(await w.client.openPosition({ ...who, side, qty: 10n * U }), [alice.kp]).must();
      const close = await w.client.closePosition(who), out = await w.client.closePosition({ ...who, limitPrice: atAnyPrice });
      w.send([propAmmUpdate(w.programs.propAmm, { ctx: w.maker!.ctx.publicKey, owner: w.maker!.trader.kp.publicKey, paused: false, halfSpreadBps: 150n, impactBps: 1n, maxFillQty: 1_000n * U })], [w.maker!.trader.kp]).must();
      expect(w.send(close, [alice.kp]).ok, side).toBe(false);
      w.send(out, [alice.kp]).must();
      expect(size()).toBe(0n);
    }
  });

  it("a close asks for no more than can be closed, on a side that was cut too", async () => {
    const { w, alice, who, size } = await trading(), key = w.markets[0].key;
    w.send(await w.client.openPosition({ ...who, side: "long", qty: 50n * U }), [alice.kp]).must();
    const qtyOf = async (qty?: bigint) => { const ixs = await w.client.closePosition({ ...who, qty }); return decodeMatcherOrders(ixs[ixs.length - 1])!.find((o) => o.market.equals(key))!; };
    for (const qty of [undefined, 50n * U, 500n * U]) expect(await qtyOf(qty)).toMatchObject({ qty: 50n * U, onlyReduce: true });
    expect((await qtyOf(20n * U)).qty).toBe(20n * U);
    // a liquidation cut the longs to a half: 50 units stand for 25 contracts
    const d = w.data(key), at = MktOff.oiLong; d.writeBigUInt64LE(d.readBigUInt64LE(at) / 2n, at); w.setData(key, w.programs.percolator, d);
    for (const qty of [undefined, 50n * U]) expect((await qtyOf(qty)).qty).toBe(25n * U);
    expect(size()).toBe(50n * U);
  });

  it("a market that was closed and made again at the same address is not traded", async () => {
    const w = new World(), kp = Keypair.generate(), core = w.programs.percolator, old = w.addMarket("SOL", { maxStaleness: 10n }, PRICE, kp);
    await w.addMaker(10_000n * U);
    const alice = await w.trader(1_000n * U), client = w.client, order = { portfolio: alice.portfolio, taker: alice.kp.publicKey, symbol: "SOL", side: "long" as const, qty: U };
    await client.openPosition(order);
    w.warp(30n);
    w.send([startWindDown(core, { market: old.key }), resolveMarket(core, { market: old.key }), closeMarket(core, { market: old.key, rentTo: w.admin.publicKey })]).must();
    w.addMarket("SOL2", { tradeFeeBps: 100n }, PRICE, kp);
    await expect(client.openPosition(order)).rejects.toThrow(/closed and made again/);
    await expect(client.previewTrade(order)).rejects.toThrow(/closed and made again/);
  });

  it("a market that was made again on another dex is not shown and not traded, though its number is the same", async () => {
    const w = new World(), kp = Keypair.generate(), core = w.programs.percolator, old = w.addMarket("SOL", { maxStaleness: 10n }, PRICE, kp), dex2 = Keypair.generate(), thief = Keypair.generate();
    await w.addMaker(10_000n * U);
    const alice = await w.trader(1_000n * U), client = w.client, order = { portfolio: alice.portfolio, taker: alice.kp.publicKey, symbol: "SOL", side: "long" as const, qty: U };
    w.fund(thief.publicKey); w.warp(30n);
    w.send([startWindDown(core, { market: old.key }), resolveMarket(core, { market: old.key }), closeMarket(core, { market: old.key, rentTo: w.admin.publicKey })]).must();
    w.send(createDexIxs(core, { dex: dex2.publicKey, payer: w.payer.publicKey, mint: w.mint.publicKey }), [dex2]).must();
    w.send(createMarketIxs(core, { dex: dex2.publicKey, payer: w.payer.publicKey, market: kp.publicKey, mint: w.mint.publicKey, oracleAuth: thief.publicKey, terms: w.terms() }), [kp]).must();
    w.price({ ...old, oracle: thief }, 7n * U);
    expect(w.market(kp.publicKey).marketId).toBe(old.id);
    for (const f of [() => client.getMarket("SOL"), () => client.getMarkets(), () => client.previewTrade(order), () => client.openPosition(order)]) await expect(f()).rejects.toThrow(/belongs to another dex/);
  });

  it("an account that only looks like a portfolio, a market or a dex is not shown", async () => {
    const { w, who } = await trading(), fake = Keypair.generate().publicKey, stranger = Keypair.generate().publicKey, d = w.deployment();
    w.setData(fake, stranger, w.data(who.portfolio));
    await expect(w.client.getPortfolio(fake)).rejects.toThrow(/not an account of this deployment/);
    await expect(w.client.getHealth(fake)).rejects.toThrow(/not an account of this deployment/);
    expect(await w.client.getPortfolio(Keypair.generate().publicKey)).toBeNull();
    // Core's own, but of another dex
    const other = w.data(who.portfolio); stranger.toBuffer().copy(other, PflOff.dex);
    w.setData(fake, w.programs.percolator, other);
    await expect(w.client.getPortfolio(fake)).rejects.toThrow(/belongs to another dex/);
    w.setData(fake, stranger, w.data(d.markets.SOL.market));
    await expect(new LeanClient(w.connection(), { ...d, markets: { SOL: { ...d.markets.SOL, market: fake } } }).getMarket("SOL")).rejects.toThrow(/not an account of this deployment/);
    w.setData(fake, stranger, w.data(d.dex));
    await expect(new LeanClient(w.connection(), { ...d, dex: fake }).getDex()).rejects.toThrow(/not an account of this deployment/);
  });

  it("a gain in a market that pays a quarter is shown as that quarter", async () => {
    const { w, alice } = await trading(), m = w.markets[0], core = w.programs.percolator, gain = 1_000n * U;
    const d = w.data(m.key); d[MktOff.status] = STATUS.RESOLVED;
    for (const [at, v] of [[MktOff.resolvedNum, 1n], [MktOff.resolvedDen, 4n], [MktOff.totalPosPnl, gain], [MktOff.realizedPool, gain], [MktOff.activeLegs, 1n]] as const) d.writeBigUInt64LE(v, at);
    w.setData(m.key, core, d);
    const p = w.data(alice.portfolio), o = PflOff.headerSize; p[o] = 1; p[o + LegOff.side] = SIDE.FLAT;
    p.writeBigUInt64LE(m.id, o + LegOff.marketId); m.key.toBuffer().copy(p, o + LegOff.market); p.writeBigUInt64LE(gain, o + LegOff.posPnl); w.setData(alice.portfolio, core, p);
    const h = await w.client.getHealth(alice.portfolio);
    expect([h.legs[0].unpaid, h.legs[0].pnl]).toEqual([gain, gain / 4n]);
    w.send(await w.client.claimResolved({ portfolio: alice.portfolio, market: m.key })).must();
    expect(w.portfolio(alice.portfolio).capital).toBe(h.equity);
  });

  it("minShares and minPayout", async () => {
    const w = new World(), module = w.programs.insuranceModule, market = Keypair.generate();
    const pool = deriveInsPool(module, market.publicKey, 0n, 20n, 0)[0];
    w.addMarket("SOL", { insuranceAuth: pool }, PRICE, market);
    w.send([insInitPool(module, { payer: w.payer.publicKey, market: market.publicKey, dex: w.dex.publicKey, quoteMint: w.mint.publicKey, percolatorProgram: w.programs.percolator, cooldownSlots: 0n, withdrawDelaySlots: 20n })]).must();
    const d = w.deployment(), client = new LeanClient(w.connection(), { ...d, markets: { SOL: { ...d.markets.SOL, insPool: pool } } });
    const who = Keypair.generate(), receipt = Keypair.generate();
    w.fund(who.publicKey);
    const source = w.tokenAccount(who.publicKey, 100n * U), dest = w.tokenAccount(who.publicKey);
    const at = { symbol: "SOL", kind: "insurance" as const, owner: who.publicKey, receipt: receipt.publicKey };
    const deposit = (minShares: bigint) => client.poolDeposit({ ...at, freshReceipt: true, sourceToken: source, amount: 100n * U, minShares });
    expect(w.send(await deposit(1_000n * U), [who, receipt]).ok).toBe(false);
    w.send(await deposit(1n), [who, receipt]).must();
    const shares = parseModuleInsReceipt(w.data(receipt.publicKey)).shares;
    w.send(await client.poolRequestWithdraw({ ...at, shares }), [who]).must();
    w.warp(21n);
    const withdraw = (minPayout: bigint) => client.poolWithdraw({ ...at, destToken: dest, burnShares: shares, minPayout });
    expect(w.send(await withdraw(1_000n * U), [who]).ok).toBe(false);
    w.send(await withdraw(1n), [who]).must();
  });
});
