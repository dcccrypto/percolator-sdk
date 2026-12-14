/**
 * Brute-force reference for computePortfolioLiqPrice.
 *
 * computePortfolioLiqPrice finds one safe anchor and bisects outward, which
 * is only right if the safe set of the solved price is one contiguous
 * interval. This walks portfolioHealthAtPrice over a dense grid (log + linear
 * points, every breakpoint, and every integer in a window around each
 * reported boundary) on seeded random portfolios of 1-4 legs, and checks:
 *
 *   - alreadyLiquidatableAt set  => no sampled price is safe
 *   - otherwise, with lo = liqPriceDown || 1 and hi = liqPriceUp || maxPrice:
 *       every sampled price in [lo, hi] is safe (no reported price is past a
 *       real liquidation point), and the band holds the book's safest prices
 *       (safe prices outside it are only rounding islands beyond a liquidation
 *       point). lo-1 / hi+1 should be unsafe; where they are not (conservative
 *       fallback for near-flat exposure) the case is counted, not failed.
 *
 * The 2000 seeded cases are split into 4 shards of 500 so vitest runs them in
 * parallel. The generator and checker live in test/helpers/portfolio-liq-gridref.ts;
 * this file runs shard 0 plus the regressions, and
 * portfolio-liq-gridref-shard{1,2,3}.test.ts run the rest. Same seeds, same
 * assertions; the early-edge bound of 86 is the sum of the per-shard caps.
 */
import { describe, it, expect } from "vitest";
import {
  computePortfolioLiqPrice,
  portfolioHealthAtPrice,
  type PortfolioLiqInputs,
} from "../src/math/portfolio-liq.js";
import { describeShard } from "./helpers/portfolio-liq-gridref.js";

const liq = (input: PortfolioLiqInputs, p: bigint) => portfolioHealthAtPrice(input, p).liquidatable;

describe("computePortfolioLiqPrice regressions found by the grid reference", () => {
  it("net-flat book with negative equity is liquidatable, not 'no liq price' (seed 334550)", () => {
    // Long 2 and short 2 on one asset net to zero: no maintenance, but pending
    // fee debt makes equity -71 at every price, so equity < maintenance (0).
    const input: PortfolioLiqInputs = {
      capital: 370n,
      maintenanceMarginBps: 500n,
      legs: [
        { positionSize: 2n, entryPrice: 10n, assetIndex: 1, markPrice: 137n },
        { positionSize: -2n, entryPrice: 454n, assetIndex: 1, markPrice: 137n },
      ],
      solveAssetIndex: 1,
      netOpposingLegs: true,
      feeCredits: -440n,
      maxPrice: 80_162_275_510n,
    };
    expect(liq(input, 1n)).toBe(true);
    expect(liq(input, 137n)).toBe(true);
    expect(liq(input, 80_162_275_510n)).toBe(true);
    const out = computePortfolioLiqPrice(input);
    expect(out.alreadyLiquidatableAt).toBe(1n);
  });

  it("liqPriceUp is the first liquidation point above the safe band, not past it (seed 334708)", () => {
    // Long with a raw target far above: the lag penalty makes it liquidatable
    // above some price. Rounding makes safe/unsafe alternate there; bisection
    // reported 495934047963 though 495934047474 is already liquidatable.
    const input: PortfolioLiqInputs = {
      capital: 2n,
      maintenanceMarginBps: 1000n,
      legs: [
        {
          positionSize: 9674n,
          entryPrice: 36_177_213_389n,
          assetIndex: 2,
          markPrice: 29_328_633n,
          rawTargetPrice: 85_770_618_075n,
        },
      ],
      solveAssetIndex: 2,
      netOpposingLegs: true,
    };
    expect(liq(input, 495_934_047_474n)).toBe(true);
    const out = computePortfolioLiqPrice(input);
    expect(out.liqPriceUp).toBeGreaterThan(out.liqPriceDown);
    expect(out.liqPriceUp).toBeLessThan(495_934_047_474n);
    for (let p = out.liqPriceUp - 2000n; p <= out.liqPriceUp; p++) expect(liq(input, p)).toBe(false);
  });

  it("liqPriceUp of a small long with lag is not past a liquidation point (seed 334484)", () => {
    const input: PortfolioLiqInputs = {
      capital: 0n,
      maintenanceMarginBps: 50n,
      legs: [
        { positionSize: 3_900_864n, entryPrice: 14n, assetIndex: 2, rawTargetPrice: 741n, markPrice: 57_326n },
        { positionSize: 103n, entryPrice: 472n, assetIndex: 1, markPrice: 224_686n },
      ],
      solveAssetIndex: 2,
      netOpposingLegs: false,
      minNonzeroMmReq: 813n,
    };
    expect(liq(input, 104_800n)).toBe(true);
    const out = computePortfolioLiqPrice(input);
    expect(out.liqPriceUp).toBeLessThan(104_800n);
    expect(liq(input, out.liqPriceUp + 1n)).toBe(true);
    for (let p = out.liqPriceUp - 2000n; p <= out.liqPriceUp; p++) expect(liq(input, p)).toBe(false);
  });
});

describeShard(0, 27);
