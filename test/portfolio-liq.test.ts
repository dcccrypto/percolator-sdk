import { describe, it, expect } from "vitest";
import { computeLiqPrice } from "../src/math/trading.js";
import {
  computePortfolioLiqPrice,
  portfolioHealthAtPrice,
  liquidationLegMaintenanceRequirement,
  liquidationRiskNotionalCeil,
  POS_SCALE,
  type PortfolioLiqInputs,
} from "../src/math/portfolio-liq.js";

const cdiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

function engineLiquidatable(entry: bigint, capital: bigint, pos: bigint, mm: bigint, P: bigint): boolean {
  const q = pos < 0n ? -pos : pos;
  const pnlScaled = (pos > 0n ? P - entry : entry - P) * q;
  const equityScaled = capital * POS_SCALE + pnlScaled;
  const notional = cdiv(q * P, POS_SCALE);
  const req = cdiv(notional * mm, 10000n);
  return equityScaled < req * POS_SCALE;
}

describe("engine-matching primitives", () => {
  it("risk notional is ceil(q*P/1e6)", () => {
    expect(liquidationRiskNotionalCeil(1_000_000n, 100_000_000n)).toBe(100_000_000n);
    expect(liquidationRiskNotionalCeil(1n, 1n)).toBe(1n); // remainder rounds up
    expect(liquidationRiskNotionalCeil(0n, 100n)).toBe(0n);
  });

  it("leg maintenance is MM on ceil notional plus lag penalty", () => {
    const q = 1_000_000n;
    const P = 100_000_000n;
    const mm = 500n;
    const noLag = liquidationLegMaintenanceRequirement(q, "long", P, P, mm);
    expect(noLag).toBe(cdiv(cdiv(q * P, POS_SCALE) * mm, 10000n));
    const withLag = liquidationLegMaintenanceRequirement(q, "long", P, P - 1_000_000n, mm);
    expect(withLag).toBeGreaterThan(noLag);
    expect(withLag - noLag).toBe(liquidationRiskNotionalCeil(q, 1_000_000n));
  });
});

describe("computePortfolioLiqPrice", () => {
  const long: PortfolioLiqInputs = {
    capital: 10_000_000n,
    maintenanceMarginBps: 500n,
    legs: [{ positionSize: 1_000_000n, entryPrice: 100_000_000n, assetIndex: 0 }],
    maxPrice: 1_000_000_000_000n,
  };

  it("single long: down-crossing, not up, and it brackets the engine boundary", () => {
    const r = computePortfolioLiqPrice(long);
    expect(r.liqPriceDown).toBeGreaterThan(0n);
    expect(r.liqPriceUp).toBe(0n);
    const at = portfolioHealthAtPrice(long, r.liqPriceDown);
    expect(at.liquidatable).toBe(false);
    expect(portfolioHealthAtPrice(long, r.liqPriceDown - 1n).liquidatable).toBe(true);
    expect(engineLiquidatable(100_000_000n, 10_000_000n, 1_000_000n, 500n, r.liqPriceDown)).toBe(false);
    expect(engineLiquidatable(100_000_000n, 10_000_000n, 1_000_000n, 500n, r.liqPriceDown - 1n)).toBe(true);
    const isolated = computeLiqPrice(100_000_000n, 10_000_000n, 1_000_000n, 500n);
    const slack = isolated / 100n + 2n;
    expect(r.liqPriceDown).toBeGreaterThanOrEqual(isolated > slack ? isolated - slack : 0n);
    expect(r.liqPriceDown).toBeLessThanOrEqual(isolated + slack);
    expect(r.isolatedLiqPrice).toBe(isolated);
  });

  it("single short: up-crossing, not down", () => {
    const short: PortfolioLiqInputs = {
      ...long,
      legs: [{ positionSize: -1_000_000n, entryPrice: 100_000_000n, assetIndex: 0 }],
    };
    const r = computePortfolioLiqPrice(short);
    expect(r.liqPriceDown).toBe(0n);
    expect(r.liqPriceUp).toBeGreaterThan(0n);
    expect(portfolioHealthAtPrice(short, r.liqPriceUp).liquidatable).toBe(false);
    expect(portfolioHealthAtPrice(short, r.liqPriceUp + 1n).liquidatable).toBe(true);
  });

  it("pending K/F debit raises a long's liq price (less equity)", () => {
    const base = computePortfolioLiqPrice(long);
    const worse = computePortfolioLiqPrice({ ...long, pendingKf: -1_000_000n });
    expect(worse.liqPriceDown).toBeGreaterThan(base.liqPriceDown);
  });

  it("credit-rate haircut raises a long's liq price", () => {
    const base = computePortfolioLiqPrice(long);
    const worse = computePortfolioLiqPrice({ ...long, creditHaircut: 1_000_000n });
    expect(worse.liqPriceDown).toBeGreaterThan(base.liqPriceDown);
  });

  it("funding credit lowers a long's liq price", () => {
    const base = computePortfolioLiqPrice(long);
    const better = computePortfolioLiqPrice({ ...long, funding: 1_000_000n });
    expect(better.liqPriceDown).toBeLessThan(base.liqPriceDown);
  });

  it("G5 netting of opposing legs on the same asset shrinks IM vs summing both", () => {
    const hedged: PortfolioLiqInputs = {
      capital: 10_000_000n,
      maintenanceMarginBps: 500n,
      legs: [
        { positionSize: 2_000_000n, entryPrice: 100_000_000n, assetIndex: 0 },
        { positionSize: -1_000_000n, entryPrice: 100_000_000n, assetIndex: 0 },
      ],
      netOpposingLegs: true,
      maxPrice: 1_000_000_000_000n,
    };
    const gross: PortfolioLiqInputs = { ...hedged, netOpposingLegs: false };
    const netH = portfolioHealthAtPrice(hedged, 100_000_000n);
    const grossH = portfolioHealthAtPrice(gross, 100_000_000n);
    expect(netH.maintenance).toBeLessThan(grossH.maintenance);
    // Net is a 1-lot long, so it should match the single-long book at the same entry.
    const single = portfolioHealthAtPrice(long, 100_000_000n);
    expect(netH.maintenance).toBe(single.maintenance);
  });

  it("a two-asset book uses the other asset's mark; a drop in the solved asset can liquidate", () => {
    const book: PortfolioLiqInputs = {
      capital: 5_000_000n,
      maintenanceMarginBps: 500n,
      legs: [
        { positionSize: 1_000_000n, entryPrice: 100_000_000n, assetIndex: 0 },
        { positionSize: 1_000_000n, entryPrice: 50_000_000n, assetIndex: 1, markPrice: 50_000_000n },
      ],
      solveAssetIndex: 0,
      maxPrice: 1_000_000_000_000n,
    };
    const r = computePortfolioLiqPrice(book);
    expect(r.liqPriceDown).toBeGreaterThan(0n);
    expect(portfolioHealthAtPrice(book, r.liqPriceDown).liquidatable).toBe(false);
    expect(portfolioHealthAtPrice(book, r.liqPriceDown - 1n).liquidatable).toBe(true);
    // Isolated (capital all attributed to asset 0) is optimistic vs the real book IM.
    expect(r.liqPriceDown).toBeGreaterThan(r.isolatedLiqPrice);
  });

  it("a long with raw target below the mark pays a lag penalty (maint at mark rises; an up-crossing appears)", () => {
    const lagged: PortfolioLiqInputs = {
      ...long,
      legs: [{ ...long.legs[0], rawTargetPrice: 99_500_000n }],
    };
    const atMark = portfolioHealthAtPrice(long, 100_000_000n);
    const atLag = portfolioHealthAtPrice(lagged, 100_000_000n);
    expect(atLag.maintenance).toBeGreaterThan(atMark.maintenance);
    const tight = computePortfolioLiqPrice(lagged);
    // Below the raw target a long has zero lag, so the down-crossing is unchanged.
    // Above it the lag grows with P and a short-style up-crossing appears.
    expect(tight.liqPriceDown).toBe(computePortfolioLiqPrice(long).liqPriceDown);
    expect(tight.liqPriceUp).toBeGreaterThan(0n);
    expect(portfolioHealthAtPrice(lagged, tight.liqPriceUp).liquidatable).toBe(false);
    expect(portfolioHealthAtPrice(lagged, tight.liqPriceUp + 1n).liquidatable).toBe(true);
  });
});
