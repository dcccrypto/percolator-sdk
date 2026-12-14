import { describe, it, expect } from "vitest";
import {
  computePortfolioLiqPrice,
  portfolioHealthAtPrice,
  liquidationLegMaintenanceRequirement,
  marginRequirement,
  targetLagAdverseDelta,
  type PortfolioLiqInputs,
} from "../src/math/portfolio-liq.js";

const E6 = 1_000_000n;
const base: PortfolioLiqInputs = {
  capital: 10n * E6,
  maintenanceMarginBps: 500n,
  legs: [{ positionSize: E6, entryPrice: 100n * E6, assetIndex: 0 }],
};
const shortBook: PortfolioLiqInputs = {
  ...base,
  legs: [{ positionSize: -E6, entryPrice: 100n * E6, assetIndex: 0 }],
};

describe("margin primitives", () => {
  it("targetLagAdverseDelta covers every side/target combination", () => {
    expect(targetLagAdverseDelta("long", 100n, 90n)).toBe(10n);
    expect(targetLagAdverseDelta("long", 100n, 110n)).toBe(0n);
    expect(targetLagAdverseDelta("short", 100n, 110n)).toBe(10n);
    expect(targetLagAdverseDelta("short", 100n, 90n)).toBe(0n);
  });

  it("marginRequirement: zero notional, zero bps, floor", () => {
    expect(marginRequirement(0n, 500n, 7n)).toBe(0n);
    expect(marginRequirement(-5n, 500n)).toBe(0n);
    expect(marginRequirement(1000n, 0n, 0n)).toBe(0n);
    expect(marginRequirement(1000n, 0n, 9n)).toBe(9n);
    expect(marginRequirement(1000n, 500n, 1n)).toBe(50n);
    expect(marginRequirement(1000n, 500n, 80n)).toBe(80n);
  });

  it("leg maintenance is zero for zero size; short lag adds penalty", () => {
    expect(liquidationLegMaintenanceRequirement(0n, "long", 100n * E6, 100n * E6, 500n)).toBe(0n);
    const noLag = liquidationLegMaintenanceRequirement(E6, "short", 100n * E6, 100n * E6, 500n);
    const lag = liquidationLegMaintenanceRequirement(E6, "short", 100n * E6, 101n * E6, 500n);
    expect(lag - noLag).toBe(E6);
  });
});

describe("portfolioHealthAtPrice branches", () => {
  it("non-positive trial price is inert", () => {
    expect(portfolioHealthAtPrice(base, 0n)).toEqual({
      equity: 0n, maintenance: 0n, liquidatable: false, markPnl: 0n,
    });
    expect(portfolioHealthAtPrice(base, -1n).liquidatable).toBe(false);
  });

  it("empty legs: solved asset defaults to 0, equity is capital", () => {
    const h = portfolioHealthAtPrice({ ...base, legs: [] }, 100n * E6);
    expect(h.equity).toBe(base.capital);
    expect(h.maintenance).toBe(0n);
  });

  it("other-asset leg needs a positive markPrice", () => {
    const legs = [
      { positionSize: E6, entryPrice: 100n * E6, assetIndex: 0 },
      { positionSize: E6, entryPrice: 50n * E6, assetIndex: 1 },
    ];
    expect(() => portfolioHealthAtPrice({ ...base, legs, solveAssetIndex: 0 }, 100n * E6)).toThrow(/needs a markPrice/);
    legs[1] = { ...legs[1], markPrice: 0n } as (typeof legs)[number] & { markPrice: bigint };
    expect(() => portfolioHealthAtPrice({ ...base, legs, solveAssetIndex: 0 }, 100n * E6)).toThrow(/needs a markPrice/);
    legs[1] = { ...legs[1], markPrice: 60n * E6 } as (typeof legs)[number] & { markPrice: bigint };
    const h = portfolioHealthAtPrice({ ...base, legs, solveAssetIndex: 0 }, 100n * E6);
    expect(h.markPnl).toBe(10n * E6); // 1 unit * (60-50)
  });

  it("zero-size legs are dropped with and without netting", () => {
    const legs = [
      { positionSize: 0n, entryPrice: 100n * E6, assetIndex: 0 },
      { positionSize: E6, entryPrice: 100n * E6, assetIndex: 0 },
    ];
    for (const net of [true, false]) {
      const h = portfolioHealthAtPrice({ ...base, legs, netOpposingLegs: net }, 100n * E6);
      expect(h.maintenance).toBe(5n * E6);
    }
  });

  it("legs without assetIndex default to asset 0", () => {
    const legs = [{ positionSize: E6, entryPrice: 100n * E6 }];
    for (const net of [true, false]) {
      const h = portfolioHealthAtPrice({ ...base, legs, netOpposingLegs: net }, 90n * E6);
      expect(h.markPnl).toBe(-10n * E6);
    }
  });

  it("netting vs not netting opposing legs on one asset", () => {
    const legs = [
      { positionSize: 2n * E6, entryPrice: 100n * E6, assetIndex: 0 },
      { positionSize: -E6, entryPrice: 110n * E6, assetIndex: 0 },
    ];
    const netted = portfolioHealthAtPrice({ ...base, legs }, 100n * E6);
    const raw = portfolioHealthAtPrice({ ...base, legs, netOpposingLegs: false }, 100n * E6);
    expect(netted.maintenance).toBe(5n * E6); // net 1 long
    expect(raw.maintenance).toBe(15n * E6); // 2 + 1 units at 5%
    expect(netted.markPnl).toBe(raw.markPnl);
  });

  it("net-short group keeps the short-side average entry; fully offset legs vanish", () => {
    const shortNet = [
      { positionSize: -2n * E6, entryPrice: 100n * E6, assetIndex: 0 },
      { positionSize: E6, entryPrice: 90n * E6, assetIndex: 0 },
    ];
    const r = computePortfolioLiqPrice({ ...base, legs: shortNet });
    expect(r.isolatedLiqPrice).toBeGreaterThan(100n * E6);
    const flat = [
      { positionSize: E6, entryPrice: 100n * E6, assetIndex: 0 },
      { positionSize: -E6, entryPrice: 100n * E6, assetIndex: 0 },
    ];
    expect(computePortfolioLiqPrice({ ...base, legs: flat })).toEqual({
      liqPrice: 0n, liqPriceDown: 0n, liqPriceUp: 0n, isolatedLiqPrice: 0n,
    });
  });

  it("markPrice and rawTargetPrice on any leg of a netted group are used", () => {
    const legs = [
      { positionSize: E6, entryPrice: 100n * E6, assetIndex: 1, markPrice: 100n * E6, rawTargetPrice: 99n * E6 },
      { positionSize: E6, entryPrice: 100n * E6, assetIndex: 1, markPrice: 100n * E6 },
      { positionSize: E6, entryPrice: 100n * E6, assetIndex: 0 },
    ];
    const withLag = portfolioHealthAtPrice({ ...base, legs, solveAssetIndex: 0 }, 100n * E6);
    const noLag = portfolioHealthAtPrice(
      { ...base, legs: legs.map((l) => ({ ...l, rawTargetPrice: undefined })), solveAssetIndex: 0 },
      100n * E6,
    );
    expect(withLag.maintenance).toBeGreaterThan(noLag.maintenance);
  });

  it("short leg lag penalty uses the raw target above the mark", () => {
    const legs = [{ positionSize: -E6, entryPrice: 100n * E6, assetIndex: 0, rawTargetPrice: 102n * E6 }];
    const h = portfolioHealthAtPrice({ ...base, legs }, 100n * E6);
    expect(h.maintenance).toBe(5n * E6 + 2n * E6);
  });

  it("fee credits count as a debit whatever their sign", () => {
    const at = 100n * E6;
    const none = portfolioHealthAtPrice(base, at).equity;
    expect(portfolioHealthAtPrice({ ...base, feeCredits: 3n * E6 }, at).equity).toBe(none - 3n * E6);
    expect(portfolioHealthAtPrice({ ...base, feeCredits: -3n * E6 }, at).equity).toBe(none - 3n * E6);
    expect(portfolioHealthAtPrice({ ...base, feeCredits: 0n }, at).equity).toBe(none);
  });

  it("fixed haircut: negative clamps to zero, positive subtracts; pending and funding add", () => {
    const at = 100n * E6;
    const none = portfolioHealthAtPrice(base, at).equity;
    expect(portfolioHealthAtPrice({ ...base, creditHaircut: -5n }, at).equity).toBe(none);
    expect(portfolioHealthAtPrice({ ...base, creditHaircut: 5n }, at).equity).toBe(none - 5n);
    expect(portfolioHealthAtPrice({ ...base, pendingKf: 7n, funding: -2n }, at).equity).toBe(none + 5n);
  });

  it("creditRate haircuts only positive PnL, and clamps odd rates", () => {
    const up = 110n * E6; // pnl +10e6
    const down = 90n * E6; // pnl -10e6
    const plain = portfolioHealthAtPrice(base, up).equity;
    const half = portfolioHealthAtPrice({ ...base, creditRate: { num: 1n, den: 2n } }, up).equity;
    expect(half).toBe(plain - 5n * E6);
    expect(portfolioHealthAtPrice({ ...base, creditRate: { num: 0n, den: 1n } }, up).equity).toBe(plain - 10n * E6);
    // negative PnL: no haircut
    expect(portfolioHealthAtPrice({ ...base, creditRate: { num: 0n, den: 1n } }, down).equity)
      .toBe(portfolioHealthAtPrice(base, down).equity);
    // den <= 0 is ignored
    expect(portfolioHealthAtPrice({ ...base, creditRate: { num: 0n, den: 0n } }, up).equity).toBe(plain);
    // negative support clamps to zero: whole positive PnL is cut
    expect(portfolioHealthAtPrice({ ...base, creditRate: { num: -1n, den: 1n } }, up).equity).toBe(plain - 10n * E6);
    // rate above 1 would give negative cut; clamped to zero
    expect(portfolioHealthAtPrice({ ...base, creditRate: { num: 3n, den: 1n } }, up).equity).toBe(plain);
  });
});

describe("computePortfolioLiqPrice branches", () => {
  it("no legs: all zero", () => {
    expect(computePortfolioLiqPrice({ ...base, legs: [] })).toEqual({
      liqPrice: 0n, liqPriceDown: 0n, liqPriceUp: 0n, isolatedLiqPrice: 0n,
    });
  });

  it("zero capital: long crosses just above entry, short just below", () => {
    const l = computePortfolioLiqPrice({ ...base, capital: 0n });
    expect(l.liqPriceDown).toBe(105_263_158n);
    const s = computePortfolioLiqPrice({ ...shortBook, capital: 0n });
    expect(s.liqPriceUp).toBe(95_238_095n);
    expect(s.liqPrice).toBe(s.liqPriceUp);
  });

  it("no safe price anywhere: alreadyLiquidatableAt = 1", () => {
    const r = computePortfolioLiqPrice({ ...base, feeCredits: 1_000_000_000_000_000n });
    expect(r).toMatchObject({ liqPrice: 0n, liqPriceDown: 0n, liqPriceUp: 0n, alreadyLiquidatableAt: 1n });
    expect(r.isolatedLiqPrice).toBeGreaterThan(0n);
  });

  it("empty search range (maxPrice 0) has no safe price", () => {
    const r = computePortfolioLiqPrice({ ...base, maxPrice: 0n });
    expect(r.alreadyLiquidatableAt).toBe(1n);
  });

  it("safe only at the top end of range is found via the hi endpoint", () => {
    // Capital 0 long: unsafe low, safe high.
    const r = computePortfolioLiqPrice({ ...base, capital: 0n, maxPrice: 1_000n * E6 });
    expect(r.liqPriceDown).toBeGreaterThan(0n);
    expect(r.liqPriceUp).toBe(0n);
  });

  it("safe band strictly inside range (both ends unsafe) gives down and up crossings", () => {
    // creditRate 0/1 caps equity at capital once PnL is positive, so
    // maintenance (growing with price) overtakes it at high prices.
    const wide: PortfolioLiqInputs = { ...base, creditRate: { num: 0n, den: 1n }, maxPrice: 1_000n * E6 };
    const r = computePortfolioLiqPrice(wide);
    expect(r.liqPriceDown).toBeGreaterThan(0n);
    expect(r.liqPriceUp).toBeGreaterThan(r.liqPriceDown);
    expect(portfolioHealthAtPrice(wide, r.liqPriceDown).liquidatable).toBe(false);
    expect(portfolioHealthAtPrice(wide, r.liqPriceDown - 1n).liquidatable).toBe(true);
    expect(portfolioHealthAtPrice(wide, r.liqPriceUp).liquidatable).toBe(false);
    expect(portfolioHealthAtPrice(wide, r.liqPriceUp + 1n).liquidatable).toBe(true);
    // liqPrice is the crossing closer to the isolated price
    const dn = r.isolatedLiqPrice > r.liqPriceDown ? r.isolatedLiqPrice - r.liqPriceDown : r.liqPriceDown - r.isolatedLiqPrice;
    const up = r.isolatedLiqPrice > r.liqPriceUp ? r.isolatedLiqPrice - r.liqPriceUp : r.liqPriceUp - r.isolatedLiqPrice;
    expect(r.liqPrice).toBe(dn <= up ? r.liqPriceDown : r.liqPriceUp);
  });

  it("two crossings picks the up side when isolated price is nearer to it", () => {
    // Capital 5, +20 pending, fully unbacked PnL: down ~78.95, up ~100, isolated 100.
    const r = computePortfolioLiqPrice({
      ...base,
      capital: 5n * E6,
      pendingKf: 20n * E6,
      creditRate: { num: 0n, den: 3n },
      maxPrice: 1_000n * E6,
    });
    expect(r.liqPriceDown).toBeGreaterThan(0n);
    expect(r.liqPriceUp).toBeGreaterThan(r.liqPriceDown);
    expect(r.isolatedLiqPrice).toBe(100n * E6);
    expect(r.liqPrice).toBe(r.liqPriceUp);
  });

  it("two crossings with a zero isolated price falls back to the down crossing", () => {
    // Un-netted hedge: the short leg carries a lag target, net solved-asset quantity is 0
    // so isolated is 0, yet the book still has a safe band.
    const r = computePortfolioLiqPrice({
      ...base,
      capital: 50n * E6,
      netOpposingLegs: false,
      maxPrice: 1_000n * E6,
      legs: [
        { positionSize: E6, entryPrice: 100n * E6, assetIndex: 0 },
        { positionSize: -E6, entryPrice: 100n * E6, assetIndex: 0, rawTargetPrice: 200n * E6 },
      ],
    });
    expect(r.isolatedLiqPrice).toBe(0n);
    expect(r.liqPriceDown).toBe(166_666_668n);
    expect(r.liqPriceUp).toBe(500_000_000n);
    expect(r.liqPrice).toBe(r.liqPriceDown);
  });

  it("solved asset with no position: no crossing at all", () => {
    const legs = [{ positionSize: E6, entryPrice: 100n * E6, assetIndex: 1, markPrice: 100n * E6 }];
    const r = computePortfolioLiqPrice({ ...base, legs, solveAssetIndex: 0 });
    expect(r.isolatedLiqPrice).toBe(0n);
    expect(r.liqPrice).toBe(0n);
  });

  it("single-leg multi-asset book: solves one asset with the other marked", () => {
    const legs = [
      { positionSize: E6, entryPrice: 100n * E6, assetIndex: 0 },
      { positionSize: -E6, entryPrice: 50n * E6, assetIndex: 1, markPrice: 50n * E6 },
    ];
    const r = computePortfolioLiqPrice({ ...base, legs, solveAssetIndex: 0 });
    expect(r.liqPriceDown).toBeGreaterThan(0n);
    expect(portfolioHealthAtPrice({ ...base, legs, solveAssetIndex: 0 }, r.liqPriceDown).liquidatable).toBe(false);
  });

  it("isolated price uses the netted solved position when netting is off", () => {
    const legs = [
      { positionSize: E6, entryPrice: 100n * E6, assetIndex: 0 },
      { positionSize: -E6 / 2n, entryPrice: 120n * E6, assetIndex: 0 },
    ];
    const r = computePortfolioLiqPrice({ ...base, legs, netOpposingLegs: false });
    expect(r.isolatedLiqPrice).toBeGreaterThan(0n);
    expect(r.liqPriceDown).toBeGreaterThan(0n);
  });
});
