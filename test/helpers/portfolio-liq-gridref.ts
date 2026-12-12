/**
 * Shared brute-force reference for computePortfolioLiqPrice (see
 * test/portfolio-liq-gridref.test.ts). Seeded portfolio generator, dense grid
 * sampler and checker. The 2000 cases are split over 4 test files so vitest
 * runs them in parallel; seeds and assertions are unchanged.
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
} from "../../src/math/portfolio-liq.js";

// mulberry32, seeded
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type R = () => number;
const pick = <T,>(r: R, xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
const big = (r: R, lo: number, hi: number): bigint => BigInt(Math.floor(lo + r() * (hi - lo + 1)));
/** log-uniform bigint in [1, 10^maxExp] */
const logBig = (r: R, maxExp: number): bigint => {
  const v = BigInt(Math.max(1, Math.floor(10 ** (r() * maxExp))));
  return v;
};

export function genPortfolio(r: R): PortfolioLiqInputs {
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

export let islands = 0;
export const earlyEdges: { seed: number; edge: bigint; gap: bigint }[] = [];

export const CASES = 2000;
export const BASE_SEED = 0x51a7e;

export interface ShardReport {
  mismatches: Mismatch[];
  kinds: Record<string, number>;
  islands: number;
  earlyEdges: { seed: number; edge: bigint; gap: bigint }[];
}

/** Run seeds [BASE_SEED+from, BASE_SEED+to) exactly as the single-file test did. */
export function runCases(from: number, to: number): ShardReport {
  islands = 0;
  earlyEdges.length = 0;
  const mismatches: Mismatch[] = [];
  const kinds: Record<string, number> = {};
  for (let i = from; i < to; i++) {
    const seed = BASE_SEED + i;
    const r = rng(seed);
    const input = genPortfolio(r);
    const m = checkAgainstGrid(input, seed, r);
    if (m) {
      mismatches.push(m);
      kinds[m.kind] = (kinds[m.kind] ?? 0) + 1;
    }
  }
  return { mismatches, kinds, islands, earlyEdges: [...earlyEdges] };
}

/**
 * One shard of the 2000-case grid test: cases [shard*500, shard*500+500).
 * earlyCap is this shard's share of the "86 conservative early edges at the
 * time of the fix" bound (more means edges got looser).
 */
export function describeShard(shard: number, earlyCap: number): void {
  const PER = CASES / 4;
  describe("computePortfolioLiqPrice vs brute-force grid reference", () => {
    it(`0 mismatches on seeded random portfolios of 1-4 legs, shard ${shard}/4 (cases ${shard * PER}-${(shard + 1) * PER - 1} of ${CASES})`, () => {
      const rep = runCases(shard * PER, (shard + 1) * PER);
      const report = {
        shard,
        cases: PER,
        mismatches: rep.mismatches.length,
        kinds: rep.kinds,
        islandSamplesOutsideBand: rep.islands,
        conservativeEarlyEdges: rep.earlyEdges.length,
        first: rep.mismatches.slice(0, 10).map((m) => ({
          seed: m.seed,
          kind: m.kind,
          price: m.price.toString(),
          down: m.out.liqPriceDown.toString(),
          up: m.out.liqPriceUp.toString(),
          already: m.out.alreadyLiquidatableAt?.toString(),
        })),
      };
      writeFileSync(`/tmp/portfolio-liq-gridref-${shard}.json`, JSON.stringify(report, null, 2));
      expect(rep.mismatches.length).toBe(0);
      expect(rep.earlyEdges.length).toBeLessThanOrEqual(earlyCap);
    }, 600_000);
  });
}
