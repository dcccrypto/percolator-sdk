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
 */
import { describe, it, expect } from "vitest";
import { writeFileSync } from "node:fs";
import {
  computePortfolioLiqPrice,
  portfolioHealthAtPrice,
  MAX_ORACLE_PRICE,
  type PortfolioLiqInputs,
  type PortfolioLiqLeg,
  type PortfolioLiqPrice,
} from "../src/math/portfolio-liq.js";

// mulberry32, seeded
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type R = () => number;
const pick = <T,>(r: R, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
const big = (r: R, lo: number, hi: number): bigint => BigInt(Math.floor(lo + r() * (hi - lo + 1)));
/** log-uniform bigint in [1, 10^maxExp] */
const logBig = (r: R, maxExp: number): bigint => {
  const v = BigInt(Math.max(1, Math.floor(10 ** (r() * maxExp))));
  return v;
};

function genPortfolio(r: R): PortfolioLiqInputs {
  const nLegs = 1 + Math.floor(r() * 4);
  const assets = [0, 1, 2];
  const legs: PortfolioLiqLeg[] = [];
  const marks = new Map<number, bigint>();
  const priceScale = pick(r, [3, 6, 8, 9, 11]); // entry ~ 10^priceScale
  for (let i = 0; i < nLegs; i++) {
    const assetIndex = pick(r, assets);
    const entryPrice = logBig(r, priceScale) + 1n;
    if (!marks.has(assetIndex)) marks.set(assetIndex, logBig(r, priceScale) + 1n);
    // sizes: fractional units, whole units, or hedge-ish copy of a previous leg
    let positionSize: bigint;
    const prev = legs.length > 0 ? pick(r, legs) : undefined;
    if (prev && r() < 0.35) {
      positionSize = -prev.positionSize + big(r, -3, 3) * pick(r, [1n, 7n, 1000n, 333_333n]);
      if (r() < 0.7) {
        legs.push({ ...prev, positionSize, entryPrice });
        continue;
      }
    } else {
      positionSize = logBig(r, 9) * (r() < 0.5 ? 1n : -1n);
    }
    if (positionSize === 0n) positionSize = 1n;
    const leg: PortfolioLiqLeg = { positionSize, entryPrice, assetIndex };
    if (r() < 0.8) leg.markPrice = marks.get(assetIndex)!;
    if (r() < 0.3) leg.rawTargetPrice = logBig(r, priceScale) + 1n;
    legs.push(leg);
  }
  // every non-solved asset needs a mark: set it on all legs of that asset
  for (const l of legs) if (l.markPrice === undefined) l.markPrice = marks.get(l.assetIndex ?? 0)!;
  const input: PortfolioLiqInputs = {
    capital: r() < 0.1 ? 0n : logBig(r, Math.min(15, priceScale + 6)),
    maintenanceMarginBps: pick(r, [0n, 1n, 50n, 250n, 500n, 1000n, 5000n, 9999n, 10_000n]),
    legs,
    solveAssetIndex: pick(r, legs).assetIndex,
    netOpposingLegs: r() < 0.5,
  };
  if (r() < 0.3) input.minNonzeroMmReq = logBig(r, 6);
  if (r() < 0.4) input.pendingKf = logBig(r, priceScale + 3) * (r() < 0.5 ? 1n : -1n);
  if (r() < 0.4) input.funding = logBig(r, priceScale + 2) * (r() < 0.5 ? 1n : -1n);
  if (r() < 0.2) input.feeCredits = logBig(r, 5) * (r() < 0.5 ? 1n : -1n);
  if (r() < 0.2) input.creditHaircut = logBig(r, 6);
  if (r() < 0.3) input.creditRate = { num: big(r, 0, 10), den: big(r, 1, 10) };
  if (r() < 0.5) input.maxPrice = logBig(r, 12) + 10n;
  if (input.maxPrice !== undefined && input.maxPrice > MAX_ORACLE_PRICE) input.maxPrice = MAX_ORACLE_PRICE;
  return input;
}

const WINDOW = 192n;

function samplePoints(input: PortfolioLiqInputs, out: PortfolioLiqPrice, M: bigint, r: R): bigint[] {
  const pts = new Set<bigint>();
  const add = (p: bigint) => {
    if (p >= 1n && p <= M) pts.add(p);
  };
  const addWin = (c: bigint, w: bigint) => {
    for (let d = -w; d <= w; d++) add(c + d);
  };
  const Mn = Number(M);
  const N = 300;
  for (let k = 0; k <= N; k++) {
    add(BigInt(Math.round(Mn ** (k / N))));
    add(BigInt(Math.round((Mn * k) / N)));
  }
  for (let k = 0; k < 100; k++) add(BigInt(Math.floor(r() * Mn)) + 1n);
  addWin(1n, 64n);
  addWin(M, 64n);
  // breakpoints: entries, marks, raw targets
  for (const l of input.legs) {
    addWin(l.entryPrice, 16n);
    if (l.markPrice !== undefined) addWin(l.markPrice, 16n);
    if (l.rawTargetPrice !== undefined) addWin(l.rawTargetPrice, 16n);
  }
  // every integer around each reported boundary, plus a geometric walk out
  for (const c of [out.liqPriceDown, out.liqPriceUp, out.liqPrice, out.isolatedLiqPrice]) {
    if (c === 0n) continue;
    addWin(c, WINDOW);
    for (let s = WINDOW; s < M; s *= 2n) {
      add(c - s);
      add(c + s);
    }
  }
  return [...pts].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export interface Mismatch {
  seed: number;
  kind: string;
  price: bigint;
  out: PortfolioLiqPrice;
}

export function checkAgainstGrid(input: PortfolioLiqInputs, seed: number, r: R): Mismatch | null {
  const out = computePortfolioLiqPrice(input);
  const M = input.maxPrice ?? MAX_ORACLE_PRICE;
  const score = (p: bigint) => {
    const h = portfolioHealthAtPrice(input, p);
    return h.equity - h.maintenance;
  };
  const pts = samplePoints(input, out, M, r);
  if (out.alreadyLiquidatableAt !== undefined) {
    for (const p of pts) if (score(p) >= 0n) return { seed, kind: "safe price but reported liquidatable everywhere", price: p, out };
    return null;
  }
  const lo = out.liqPriceDown === 0n ? 1n : out.liqPriceDown;
  const hi = out.liqPriceUp === 0n ? M : out.liqPriceUp;
  if (lo > hi) return { seed, kind: "down > up", price: lo, out };
  // A reported price should be the last safe one before the first liquidation
  // point, so the price just past it is unsafe. The one allowed exception is
  // the conservative fallback for near-flat exposure: the edge is reported
  // early (toward the safe band), never past a liquidation point. Count those
  // with the distance to the nearest unsafe sample beyond the edge.
  const early = (edge: bigint, dir: bigint) => {
    let gap: bigint | undefined;
    for (const p of pts) {
      if ((p - edge) * dir > 0n && score(p) < 0n) {
        const d = (p - edge) * dir;
        if (gap === undefined || d < gap) gap = d;
      }
    }
    earlyEdges.push({ seed, edge, gap: gap ?? -1n });
  };
  if (out.liqPriceDown !== 0n && score(out.liqPriceDown - 1n) >= 0n) early(out.liqPriceDown, -1n);
  if (out.liqPriceUp !== 0n && out.liqPriceUp < M && score(out.liqPriceUp + 1n) >= 0n) early(out.liqPriceUp, 1n);
  let bestIn: bigint | undefined;
  let bestOut: { p: bigint; s: bigint } | undefined;
  for (const p of pts) {
    const s = score(p);
    const inside = p >= lo && p <= hi;
    // Every price between the two reported liquidation prices must be safe;
    // an unsafe one means a reported price lies past a real liquidation point.
    if (inside && s < 0n) return { seed, kind: "unsafe inside reported safe band", price: p, out };
    if (inside && (bestIn === undefined || s > bestIn)) bestIn = s;
    if (!inside && s >= 0n) {
      islands++;
      if (bestOut === undefined || s > bestOut.s) bestOut = { p, s };
    }
  }
  // Safe prices outside the band are only allowed as rounding islands beyond a
  // liquidation point, never as the book's real (safest) band.
  const slack = 4n + 4n * BigInt(input.legs.length);
  if (bestOut !== undefined && (bestIn === undefined || bestOut.s > bestIn + slack)) {
    return { seed, kind: "reported band misses the safest prices", price: bestOut.p, out };
  }
  return null;
}

let islands = 0;
const earlyEdges: { seed: number; edge: bigint; gap: bigint }[] = [];

const CASES = 2000;
const BASE_SEED = 0x51a7e;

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

describe("computePortfolioLiqPrice vs brute-force grid reference", () => {
  it(`0 mismatches on ${CASES} seeded random portfolios of 1-4 legs`, () => {
    const mismatches: Mismatch[] = [];
    const kinds: Record<string, number> = {};
    for (let i = 0; i < CASES; i++) {
      const seed = BASE_SEED + i;
      const r = rng(seed);
      const input = genPortfolio(r);
      const m = checkAgainstGrid(input, seed, r);
      if (m) {
        mismatches.push(m);
        kinds[m.kind] = (kinds[m.kind] ?? 0) + 1;
      }
    }
    const report = {
      cases: CASES,
      mismatches: mismatches.length,
      kinds,
      islandSamplesOutsideBand: islands,
      conservativeEarlyEdges: earlyEdges.length,
      earlyMaxRelGap: earlyEdges.reduce((m, e) => Math.max(m, Number(e.gap) / Number(e.edge)), 0),
      earlyWorst: [...earlyEdges]
        .sort((a, b) => Number(b.gap) / Number(b.edge) - Number(a.gap) / Number(a.edge))
        .slice(0, 5)
        .map((e) => ({ seed: e.seed, edge: e.edge.toString(), gapToNearestUnsafeSample: e.gap.toString() })),
      first: mismatches.slice(0, 10).map((m) => ({
        seed: m.seed,
        kind: m.kind,
        price: m.price.toString(),
        down: m.out.liqPriceDown.toString(),
        up: m.out.liqPriceUp.toString(),
        already: m.out.alreadyLiquidatableAt?.toString(),
      })),
    };
    writeFileSync("/tmp/portfolio-liq-gridref.json", JSON.stringify(report, null, 2));
    expect(mismatches.length).toBe(0);
    // Conservative early edges (dust / near-flat books) on these fixed seeds:
    // 86 at the time of the fix. More means edges got looser.
    expect(earlyEdges.length).toBeLessThanOrEqual(86);
  }, 600_000);
});
