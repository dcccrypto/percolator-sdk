/**
 * Bug hunt on computePortfolioLiqPrice (src/math/portfolio-liq.ts), checked
 * against an exhaustive integer scan of portfolioHealthAtPrice over a small
 * price range (same idea as portfolio-liq-gridref, every integer instead of
 * a grid).
 *
 * Lead 1 (isolatedOf): with netOpposingLegs false the isolated entry was the
 * |size|-weighted average over long AND short legs of the solved asset
 * (long 10@100 + short 4@120 -> 105). The documented isolated price is the
 * net solved-asset position (net long 6 @ 100, what the netted path uses), so
 * isolatedLiqPrice changed with a flag that only nets maintenance, and when
 * a book has both crossings the shown liqPrice could flip to the far side.
 *
 * Lead 2 (netLegs mark): legs on one asset with different marks keep the last
 * mark for netted maintenance. One asset has one oracle mark; conflicting
 * marks are caller error with no right answer. With one mark (and at most one
 * rawTargetPrice) per asset the result is order-independent and exact. Not a bug.
 *
 * Lead 3 (edge at 1 / maxPrice -> 0n): a "last safe price" of 1 means the
 * first liquidable price below would be 0, which is not a price, so 0n ("no
 * liq price on this side") is correct; same for maxPrice. Not a bug.
 */
import { describe, it, expect } from "vitest";
import {
  computePortfolioLiqPrice,
  portfolioHealthAtPrice,
  type PortfolioLiqInputs,
  type PortfolioLiqLeg,
} from "../src/math/portfolio-liq.js";
import { computeLiqPrice } from "../src/math/trading.js";

const U = 1_000_000n; // one whole unit of position (POS_SCALE)
const absB = (x: bigint) => (x < 0n ? -x : x);

/** Exact brute force over every integer price in [1, M]. */
function bruteForce(input: PortfolioLiqInputs, M: bigint) {
  let bestP = 0n;
  let best: bigint | undefined;
  const safe: boolean[] = [false];
  for (let P = 1n; P <= M; P++) {
    const h = portfolioHealthAtPrice(input, P);
    safe.push(!h.liquidatable);
    const s = h.equity - h.maintenance;
    if (best === undefined || s > best) {
      best = s;
      bestP = P;
    }
  }
  if (!safe[Number(bestP)]) return { anySafe: false, down: 0n, up: 0n, safe };
  let lo = bestP;
  while (lo > 1n && safe[Number(lo - 1n)]) lo--;
  let hi = bestP;
  while (hi < M && safe[Number(hi + 1n)]) hi++;
  // same convention as the SDK: 0n = no crossing on that side within [1, M]
  return { anySafe: true, down: lo > 1n ? lo : 0n, up: hi < M ? hi : 0n, safe };
}

/** Isolated liq price of the net solved-asset position (net qty, entry of the side it nets to). */
function isolatedOfNet(input: PortfolioLiqInputs, solved: number): bigint {
  let net = 0n;
  let lq = 0n;
  let lpx = 0n;
  let sq = 0n;
  let spx = 0n;
  for (const l of input.legs) {
    if ((l.assetIndex ?? 0) !== solved || l.positionSize === 0n) continue;
    net += l.positionSize;
    if (l.positionSize > 0n) {
      lq += l.positionSize;
      lpx += l.entryPrice * l.positionSize;
    } else {
      sq -= l.positionSize;
      spx -= l.entryPrice * l.positionSize;
    }
  }
  if (net === 0n) return 0n;
  const entry = net > 0n ? lpx / lq : spx / sq;
  return computeLiqPrice(entry, input.capital, net, input.maintenanceMarginBps);
}

function closer(iso: bigint, down: bigint, up: bigint): bigint {
  if (iso === 0n) return down;
  return absB(iso - down) <= absB(iso - up) ? down : up;
}

// mulberry32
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
const int = (r: () => number, lo: number, hi: number) => BigInt(lo + Math.floor(r() * (hi - lo + 1)));

describe("lead 1: isolated price of a mixed long/short solved asset (netOpposingLegs false)", () => {
  // long 10@100 (lag vs raw target 100 gives an up-crossing) + short 4@120, net long 6.
  const book: PortfolioLiqInputs = {
    capital: 50n,
    maintenanceMarginBps: 500n,
    legs: [
      { positionSize: 10n * U, entryPrice: 100n, assetIndex: 0, rawTargetPrice: 100n },
      { positionSize: -4n * U, entryPrice: 120n, assetIndex: 0 },
    ],
    netOpposingLegs: false,
    maxPrice: 1000n,
  };

  it("crossings match the brute force; liqPrice is the one closer to the net position's isolated price", () => {
    const bf = bruteForce(book, 1000n);
    const out = computePortfolioLiqPrice(book);
    expect(bf.down).toBe(89n);
    expect(bf.up).toBe(112n);
    expect(out.liqPriceDown).toBe(bf.down);
    expect(out.liqPriceUp).toBe(bf.up);
    // net long 6 @ 100 with capital 50, mm 5%: (6e6*100 - 50e6) / (6e6 * 0.95) = 96
    expect(isolatedOfNet(book, 0)).toBe(96n);
    expect(out.isolatedLiqPrice).toBe(96n); // base: 101 (entry 105 = mix of 100 and 120)
    expect(out.liqPrice).toBe(89n); // base: 112, the far-side up-crossing
  });

  it("isolatedLiqPrice does not depend on netOpposingLegs (it only nets maintenance)", () => {
    const a = computePortfolioLiqPrice({ ...book, netOpposingLegs: false });
    const b = computePortfolioLiqPrice({ ...book, netOpposingLegs: true });
    expect(a.isolatedLiqPrice).toBe(b.isolatedLiqPrice);
  });

  // Crossings come from the brute force; the pick is checked against isolatedOfNet
  // (the documented net-position isolated price), so this is a regression pin.
  it("seeded sweep: crossings match brute force and the pick follows the net-position isolated price", () => {
    const r = rng(0x1ead1);
    const M = 600n;
    let both = 0;
    const bad: string[] = [];
    for (let i = 0; i < 400 && both < 150; i++) {
      const nLegs = 2 + Math.floor(r() * 2);
      const legs: PortfolioLiqLeg[] = [];
      for (let k = 0; k < nLegs; k++) {
        const sign = k === 0 ? 1n : k === 1 ? -1n : r() < 0.5 ? 1n : -1n;
        const leg: PortfolioLiqLeg = {
          positionSize: sign * int(r, 1, 20) * U,
          entryPrice: int(r, 60, 160),
          assetIndex: 0,
        };
        if (r() < 0.7) leg.rawTargetPrice = int(r, 60, 160);
        legs.push(leg);
      }
      if (r() < 0.5) for (const l of legs) l.positionSize = -l.positionSize;
      const input: PortfolioLiqInputs = {
        capital: int(r, 0, 400),
        maintenanceMarginBps: [0n, 100n, 500n, 1000n, 2000n][Math.floor(r() * 5)],
        legs,
        netOpposingLegs: false,
        maxPrice: M,
      };
      const out = computePortfolioLiqPrice(input);
      const bf = bruteForce(input, M);
      if (!bf.anySafe || bf.down === 0n || bf.up === 0n) continue;
      if (out.liqPriceDown !== bf.down || out.liqPriceUp !== bf.up) continue; // other leads' territory
      both++;
      const want = closer(isolatedOfNet(input, 0), bf.down, bf.up);
      if (out.liqPrice !== want) {
        bad.push(`#${i} cap=${input.capital} mm=${input.maintenanceMarginBps} down=${bf.down} up=${bf.up} got=${out.liqPrice} want=${want}`);
      }
    }
    expect(both).toBeGreaterThan(50);
    expect(bad).toEqual([]);
  });
});

describe("lead 2: netted mark of a non-solved asset", () => {
  // solved asset 0 long; asset 1 has two long legs and one short at the same mark.
  const legs: PortfolioLiqLeg[] = [
    { positionSize: 5n * U, entryPrice: 100n, assetIndex: 0 },
    { positionSize: 3n * U, entryPrice: 210n, assetIndex: 1, markPrice: 200n, rawTargetPrice: 190n },
    { positionSize: 2n * U, entryPrice: 180n, assetIndex: 1, markPrice: 200n },
    { positionSize: -1n * U, entryPrice: 205n, assetIndex: 1, markPrice: 200n },
  ];
  const base: PortfolioLiqInputs = { capital: 120n, maintenanceMarginBps: 1000n, legs, solveAssetIndex: 0, maxPrice: 800n };

  it("one mark per asset: exact vs brute force and independent of leg order", () => {
    const perms = [legs, [legs[0], legs[3], legs[2], legs[1]], [legs[2], legs[0], legs[1], legs[3]]];
    const outs = perms.map((p) => computePortfolioLiqPrice({ ...base, legs: p }));
    const bf = bruteForce(base, 800n);
    for (const o of outs) {
      expect(o.liqPriceDown).toBe(bf.down);
      expect(o.liqPriceUp).toBe(bf.up);
      expect(o).toEqual(outs[0]);
    }
    expect(bf.down).toBeGreaterThan(1n);
  });
});

describe("lead 3: an edge at exactly 1 or maxPrice", () => {
  // long 1 unit @ E, mm 0: equity = c + (P - E) >= 0 iff P >= E - c.
  const long1 = (E: bigint, c: bigint, M: bigint): PortfolioLiqInputs => ({
    capital: c,
    maintenanceMarginBps: 0n,
    legs: [{ positionSize: U, entryPrice: E, assetIndex: 0 }],
    maxPrice: M,
  });
  const short1 = (E: bigint, c: bigint, M: bigint): PortfolioLiqInputs => ({
    capital: c,
    maintenanceMarginBps: 0n,
    legs: [{ positionSize: -U, entryPrice: E, assetIndex: 0 }],
    maxPrice: M,
  });

  it("safe at 1 -> liqPriceDown 0n (never liquidated in range); liquidatable at 1 only -> 2", () => {
    const safeAt1 = long1(101n, 100n, 500n); // safe iff P >= 1
    expect(portfolioHealthAtPrice(safeAt1, 1n).liquidatable).toBe(false);
    expect(computePortfolioLiqPrice(safeAt1).liqPriceDown).toBe(0n);
    expect(bruteForce(safeAt1, 500n).safe.slice(1).every(Boolean)).toBe(true);

    const liqAt1 = long1(102n, 100n, 500n); // safe iff P >= 2
    expect(portfolioHealthAtPrice(liqAt1, 1n).liquidatable).toBe(true);
    expect(computePortfolioLiqPrice(liqAt1).liqPriceDown).toBe(2n);
  });

  it("safe at maxPrice -> liqPriceUp 0n; liquidatable at maxPrice only -> maxPrice - 1", () => {
    // short @ E, equity = c + (E - P) >= 0 iff P <= E + c
    const safeAtM = short1(400n, 100n, 500n);
    expect(portfolioHealthAtPrice(safeAtM, 500n).liquidatable).toBe(false);
    expect(computePortfolioLiqPrice(safeAtM).liqPriceUp).toBe(0n);
    const liqAtM = short1(399n, 100n, 500n);
    expect(portfolioHealthAtPrice(liqAtM, 500n).liquidatable).toBe(true);
    expect(computePortfolioLiqPrice(liqAtM).liqPriceUp).toBe(499n);
  });

  it("seeded sweep: every 0n edge is safe to the range end, every nonzero edge has a liquidable neighbour", () => {
    const r = rng(0xed6e3);
    const M = 400n;
    let zeroDown = 0;
    let zeroUp = 0;
    const bad: string[] = [];
    for (let i = 0; i < 300; i++) {
      const legs: PortfolioLiqLeg[] = [];
      const n = 1 + Math.floor(r() * 2);
      for (let k = 0; k < n; k++) {
        legs.push({ positionSize: (r() < 0.5 ? 1n : -1n) * int(r, 1, 8) * U, entryPrice: int(r, 1, 400), assetIndex: 0 });
      }
      const input: PortfolioLiqInputs = {
        capital: int(r, 0, 2000),
        maintenanceMarginBps: [0n, 100n, 1000n][Math.floor(r() * 3)],
        legs,
        netOpposingLegs: r() < 0.5,
        maxPrice: M,
      };
      const out = computePortfolioLiqPrice(input);
      const bf = bruteForce(input, M);
      if (out.alreadyLiquidatableAt !== undefined) {
        if (bf.anySafe) bad.push(`#${i} reported always-liquidatable but a price is safe`);
        continue;
      }
      const lo = out.liqPriceDown || 1n;
      const hi = out.liqPriceUp || M;
      for (let P = lo; P <= hi; P++) if (!bf.safe[Number(P)]) bad.push(`#${i} P=${P} in band but liquidatable`);
      if (out.liqPriceDown === 0n) zeroDown++;
      else if (bf.safe[Number(out.liqPriceDown - 1n)]) bad.push(`#${i} down ${out.liqPriceDown}-1 safe`);
      if (out.liqPriceUp === 0n) zeroUp++;
      else if (bf.safe[Number(out.liqPriceUp + 1n)]) bad.push(`#${i} up ${out.liqPriceUp}+1 safe`);
    }
    expect(bad).toEqual([]);
    expect(zeroDown).toBeGreaterThan(10);
    expect(zeroUp).toBeGreaterThan(10);
  });
});
