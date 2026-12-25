/** What is shown about a portfolio, held against what Core does with it: liquidation price, takeover, gains, and what can be taken out. */
import { describe, expect, it } from "vitest";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { World, haveElfs, U, PRICE, type TestMarket, type Trader } from "./world.js";
import {
  LegOff, MktOff, PflOff, SIDE, STATUS, U64_MAX, canClearPosition, clearDeadLeg, liquidatePortfolio, liquidationPrice, moveCounters, portfolioHealth,
  priceBounds, refreshPortfolio, MAX_PRICE, maxPriceOf, startWindDown, takeover, trade, updateOracle, withdrawable, type Portfolio,
} from "../../src/index.js";

const patched = (w: World, m: TestMarket | Trader, over: Record<number, bigint>) => {
  const address = "key" in m ? m.key : m.portfolio, d = w.data(address);
  for (const [at, v] of Object.entries(over)) d.writeBigUInt64LE(v, Number(at));
  w.setData(address, w.programs.percolator, d);
};
const p2p = (w: World, m: TestMarket, long: Trader, short: Trader, qty = U) => w.send([trade(w.programs.percolator, {
  dex: w.dex.publicKey, buyerPortfolio: long.portfolio, sellerPortfolio: short.portfolio, buyer: long.kp.publicKey, seller: short.kp.publicKey, orders: [{ market: m.key, qty }],
})], [long.kp, short.kp]).must();
/** the market as one update to `price` leaves it, without the many steps that Core would ask for */
const jump = (w: World, m: TestMarket, price: bigint) => {
  const k = moveCounters(w.market(m.key), price, false, 0n);
  patched(w, m, { [MktOff.markPrice]: price, [MktOff.kLong]: k.kLong, [MktOff.kShort]: k.kShort, [MktOff.lastOracleSlot]: w.slot });
};

describe.skipIf(!haveElfs)("the liquidation price", () => {
  it("a short with much money: it is there though far away, and Core acts at it and not one below", async () => {
    const w = new World(), m = w.addMarket("MEME", { minMm: 1n }, 1_000n), alice = await w.trader(2_000n * U), bob = await w.trader(2_000n * U);
    p2p(w, m, bob, alice);
    const lp = (await w.client.getLiquidationPrice(alice.portfolio, "MEME"))!;
    expect(lp).toBeGreaterThan(1_000n * 1_000n); // it was looked for up to 1000 times the mark, and "none" was shown
    const act = () => {
      const at = { dex: w.dex.publicKey, portfolio: alice.portfolio, markets: [m.key] };
      const refreshed = w.send([refreshPortfolio(w.programs.percolator, at)]);
      return refreshed.ok
        ? w.send([refreshPortfolio(w.programs.percolator, { ...at, portfolio: bob.portfolio }), takeover(w.programs.percolator, { dex: w.dex.publicKey, loserPortfolio: alice.portfolio, takerPortfolio: bob.portfolio, taker: bob.kp.publicKey, markets: [m.key], market: m.key, contracts: 1n })], [bob.kp])
        : w.send([liquidatePortfolio(w.programs.percolator, at)]);
    };
    const market = w.data(m.key), money = w.data(alice.portfolio), other = w.data(bob.portfolio);
    jump(w, m, lp - 1n);
    expect((await w.client.getHealth(alice.portfolio)).state).not.toMatch(/takeover|broke/);
    expect(act()).toMatchObject({ ok: false, code: 116 });
    for (const [k, d] of [[m.key, market], [alice.portfolio, money], [bob.portfolio, other]] as const) w.setData(k, w.programs.percolator, d);
    jump(w, m, lp);
    expect((await w.client.getHealth(alice.portfolio)).state).toMatch(/takeover|broke/);
    // 116 is "not liquidatable"; the taker here is on the other side of the trade, which is its own refusal (103)
    expect(act().code).not.toBe(116);
  });
  it("a market that takes no price any more has none", async () => {
    const w = new World(), m = w.addMarket("MEME", { maxStaleness: 10n }), alice = await w.trader(20n * U), bob = await w.trader(1_000n * U);
    p2p(w, m, bob, alice);
    expect(await w.client.getLiquidationPrice(alice.portfolio, "MEME")).not.toBeNull();
    w.warp(20n);
    expect(await w.client.getLiquidationPrice(alice.portfolio, "MEME"), "an old price: the next update makes it new").not.toBeNull();
    w.send([startWindDown(w.programs.percolator, { market: m.key })]).must();
    expect(await w.client.getLiquidationPrice(alice.portfolio, "MEME")).toBeNull();
    const p = w.portfolio(alice.portfolio), unpriced = { ...w.market(m.key), status: STATUS.ACTIVE, markPrice: 0n };
    expect(liquidationPrice(p, new Map([[m.key.toBase58(), unpriced]]), w.slot, m.key)).toBeNull();
  });
});

describe.skipIf(!haveElfs)("the figures of a portfolio", () => {
  const flat = (p: Portfolio, m: TestMarket, capital: bigint, gain: bigint): Portfolio => ({
    ...p, capital, legs: [{ index: 0, side: SIDE.FLAT, sideName: "flat", marketId: m.id, market: m.key, rawBasis: 0n, entryK: 0n, posPnl: gain, cachedMm: 0n, cachedIm: 0n, lockedMm: 0n }],
  });
  it("dust on a side that was cut is not up for takeover: Core refuses that", async () => {
    const w = new World(), m = w.addMarket("SOL"), alice = await w.trader(1_000n * U), bob = await w.trader(5_000n * U), o = PflOff.headerSize;
    patched(w, m, { [MktOff.oiLong]: 100n, [MktOff.rawBasisLong]: 1_000n }); // 10 units stand for one contract
    const d = w.data(alice.portfolio); d[o] = 1; d[o + LegOff.side] = SIDE.LONG; m.key.toBuffer().copy(d, o + LegOff.market); w.setData(alice.portfolio, w.programs.percolator, d);
    patched(w, alice, {
      [PflOff.capital]: 0n, [PflOff.totalLockedMm]: 500n, [PflOff.totalMm]: 1_000n, [PflOff.totalIm]: 1_000n, [o + LegOff.marketId]: m.id, [o + LegOff.rawBasis]: 5n,
      [o + LegOff.entryK]: w.market(m.key).kLong, [o + LegOff.cachedMm]: 1_000n, [o + LegOff.cachedIm]: 1_000n, [o + LegOff.lockedMm]: 500n,
    });
    const h = await w.client.getHealth(alice.portfolio);
    expect([h.legs[0].takeoverAllowed, h.state]).toEqual([false, "belowMaintenance"]);
    expect(await w.client.getLiquidationPrice(alice.portfolio, "SOL"), "no price makes dust takeable").toBeNull();
    expect(w.send([takeover(w.programs.percolator, { dex: w.dex.publicKey, loserPortfolio: alice.portfolio, takerPortfolio: bob.portfolio, taker: bob.kp.publicKey, markets: [m.key], market: m.key, contracts: 1n })], [bob.kp]).code).toBe(103);
  });
  it("a gain in a market that is gone is worth nothing", async () => {
    const w = new World(), m = w.addMarket("SOL"), alice = await w.trader(U);
    const h = portfolioHealth(flat(w.portfolio(alice.portfolio), m, 100n, 500n), new Map([[m.key.toBase58(), { ...w.market(m.key), status: STATUS.TOMBSTONED }]]), w.slot);
    expect([h.legs[0].pnl, h.equity]).toEqual([0n, 100n]);
  });
  it("a gain in a market that is gone is worth nothing though it was resolved with a full ratio", async () => {
    const w = new World(), m = w.addMarket("SOL"), alice = await w.trader(U);
    const h = portfolioHealth(flat(w.portfolio(alice.portfolio), m, 100n, 500n), new Map([[m.key.toBase58(), { ...w.market(m.key), status: STATUS.TOMBSTONED, resolvedNum: 1n, resolvedDen: 1n }]]), w.slot);
    expect([h.legs[0].pnl, h.equity]).toEqual([0n, 100n]);
  });
  it("a loss in a resolved market counts in full, not at the ratio of the gains", async () => {
    const w = new World(), m = w.addMarket("SOL"), alice = await w.trader(U), market = { ...w.market(m.key), status: STATUS.RESOLVED, resolvedNum: 1n, resolvedDen: 4n };
    const p = flat(w.portfolio(alice.portfolio), m, 1_000n, 0n), legs = [{ ...p.legs[0], side: SIDE.LONG, sideName: "long" as const, rawBasis: 10n * U, entryK: market.kLong + 100_000n }];
    market.oiLong = market.rawBasisLong = 10n * U;
    expect(portfolioHealth({ ...p, legs }, new Map([[m.key.toBase58(), market]]), w.slot).legs[0].pnl).toBe(-100n);
  });
  it("free + locked + what is still unpaid is the equity: a gain that a refresh pays is not counted twice", async () => {
    const w = new World(), m = w.addMarket("SOL"), alice = await w.trader(1_000n * U), bob = await w.trader(1_000n * U);
    const paid = portfolioHealth(flat(w.portfolio(alice.portfolio), m, 1_000n, 100n), new Map([[m.key.toBase58(), { ...w.market(m.key), totalPosPnl: 100n, realizedPool: 100n }]]), w.slot);
    expect([paid.free, paid.legs[0].unpaid, paid.legs[0].pnl, paid.equity]).toEqual([1_100n, 0n, 100n, 1_100n]);
    p2p(w, m, alice, bob, 5n * U);
    w.walkPrice(m, PRICE + 3n * U);
    for (const who of [alice, bob]) {
      const h = await w.client.getHealth(who.portfolio);
      expect(h.free + h.locked + h.legs.reduce((s, l) => s + l.unpaid, 0n)).toBe(h.equity);
      expect(h.legs.reduce((s, l) => s + l.locked, 0n)).toBe(h.locked);
      w.send(await w.client.refresh({ portfolio: who.portfolio })).must();
      const p = w.portfolio(who.portfolio);
      expect([p.capital, p.legs[0].lockedMm, p.legs[0].posPnl]).toEqual([h.free, h.legs[0].locked, h.legs[0].unpaid]);
    }
  });
});

describe.skipIf(!haveElfs)("the next price", () => {
  it("a price is not proposed that makes the open contracts worth more than Core allows", () => {
    const w = new World(), m = w.addMarket("BTC", { maxOi: 10_000_000n * U }, 99_900n * U), oi = 1_000_000n * U; // 1e17 is reached at 100 000
    patched(w, m, { [MktOff.oiLong]: oi, [MktOff.oiShort]: oi - 1n, [MktOff.rawBasisLong]: oi, [MktOff.rawBasisShort]: oi - 1n });
    w.warp(2n);
    const send = (price: bigint) => w.send([updateOracle(w.programs.percolator, { market: m.key, oracle: m.oracle.publicKey, price })], [m.oracle]);
    const max = priceBounds(w.market(m.key), 100_500n * U, w.slot).maxPrice;
    expect(max).toBe(100_000n * U);
    expect(send(max + 1n).code).toBe(114);
    send(max).must();
    w.warp(2n);
    send(priceBounds(w.market(m.key), 99_800n * U, w.slot).minPrice).must(); // down is free
  });
});

describe.skipIf(!haveElfs)("clearing and withdrawing", () => {
  it("a position is cleared from its own market only", async () => {
    const w = new World(), [m1, m2] = [w.addMarket("A", { maxStaleness: 10n }), w.addMarket("B", { maxStaleness: 10n })], a = await w.trader(1_000n * U), b = await w.trader(1_000n * U);
    p2p(w, m2, a, b);
    w.warp(20n);
    for (const m of [m1, m2]) w.send([startWindDown(w.programs.percolator, { market: m.key })]).must();
    const clear = (m: TestMarket) => w.send([clearDeadLeg(w.programs.percolator, { market: m.key, portfolio: a.portfolio })]), leg = w.portfolio(a.portfolio).legs[0];
    expect([canClearPosition(w.market(m1.key), leg), clear(m1).code]).toEqual([false, 125]);
    expect([canClearPosition(w.market(m2.key), leg), clear(m2).ok]).toEqual([true, true]);
  });
  it("money near the largest number there is: all of it above the initial margin comes out, and not one more", async () => {
    const w = new World(), m = w.addMarket("SOL"), a = await w.trader(1_000n * U), b = await w.trader(1_000n * U);
    p2p(w, m, a, b, 10n * U);
    patched(w, a, { [PflOff.capital]: U64_MAX - 10n });
    const vault = w.data(w.vault); vault.writeBigUInt64LE(U64_MAX, 64); w.setData(w.vault, TOKEN_PROGRAM_ID, vault);
    const p = w.portfolio(a.portfolio), { amount } = await w.client.getWithdrawable(a.portfolio);
    expect(amount).toBe(U64_MAX - 10n + p.totalLockedMm - p.totalIm);
    const take = async (x: bigint) => w.send(w.withdrawAnyway(a, a.token, x), [a.kp]);
    expect((await take(amount + 1n)).ok).toBe(false);
    (await take(amount)).must();
  });
});

describe("the highest price there is", () => {
  const m = (oi: bigint, markPrice: bigint) => ({ oiLong: oi, oiShort: 0n, markPrice }) as never;
  it("with no open contracts it is Core's limit", () => { expect(maxPriceOf(m(0n, 5n))).toBe(MAX_PRICE); });
  it("it is never below the present mark", () => { expect(maxPriceOf(m(10n ** 18n, 500n * U))).toBe(500n * U); });
});
