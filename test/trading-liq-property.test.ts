import { describe, it, expect } from "vitest";
import { computeLiqPrice, computePreTradeLiqPrice, computeMarkPnl } from "../src/math/trading.js";

// Reference model: engine v16 maintenance rule (percolator v16.rs
// liquidation_leg_maintenance_requirement): notional = ceil(q*P/POS_SCALE),
// req = ceil(notional*mm/1e4), liquidatable iff equity < req,
// equity = capital + q*(P-entry)/POS_SCALE (exact rational; compared scaled by POS_SCALE).
const POS_SCALE = 1_000_000n;
const cdiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

function liquidatable(entry: bigint, capital: bigint, pos: bigint, mm: bigint, P: bigint): boolean {
  const q = pos < 0n ? -pos : pos;
  const pnlScaled = (pos > 0n ? P - entry : entry - P) * q; // *1/POS_SCALE
  const equityScaled = capital * POS_SCALE + pnlScaled;
  const notional = cdiv(q * P, POS_SCALE);
  const req = cdiv(notional * mm, 10000n);
  return equityScaled < req * POS_SCALE;
}

// Deterministic, seeded PRNG (64-bit LCG). Default run is a fixed-seed sample;
// SDK_HEAVY=1 runs the full 20k/2k sweep. Override the seed with SDK_SEED to
// replay; the seed is printed in every failure message.
const HEAVY = process.env.SDK_HEAVY === "1";
const SEED = BigInt(process.env.SDK_SEED ?? "0x9e3779b97f4a7c15") & ((1n << 64n) - 1n);
const N_LIQ = HEAVY ? 20000 : 1500;
const N_FEE = HEAVY ? 2000 : 200;
const makeRng = (seed: bigint) => {
  let s = seed;
  return (n: bigint) => {
    s = (s * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n);
    return (s >> 11n) % n;
  };
};
const TIGHT = 2n;
const TIGHT_MIN = 1_000_000n;
const TIGHT_MIN_Q = 10n ** 8n;
const U64_MAX = (1n << 64n) - 1n;

type LiqCase = { entry: bigint; capital: bigint; q: bigint; mm: bigint };

// Returns a mismatch description or null. rnd only used for the zero-liq price probe.
function checkLiq(c: LiqCase, rnd: (n: bigint) => bigint, strictFloor = false): string | null {
  const { entry, capital, q, mm } = c;
  const liq = computeLiqPrice(entry, capital, q, mm);
  if (liq === 0n) {
    // long never liquidatable at positive prices tested: check a few prices
    if (q > 0n) {
      const P = 1n + rnd(entry * 3n);
      if (liquidatable(entry, capital, q, mm, P) && P > 2n) return `zero-liq long e=${entry} c=${capital} q=${q} mm=${mm} P=${P}`;
    }
    return null;
  }
  const lo = liq - liq / 100n - 2n;
  const hi = liq + liq / 100n + 2n;
  // Long: liquidatable below the boundary; short: above it.
  const below = lo > 0n ? lo : 1n;
  const longOk = !liquidatable(entry, capital, q, mm, hi) && liquidatable(entry, capital, q, mm, below);
  const shortOk = liquidatable(entry, capital, q, mm, hi) && !liquidatable(entry, capital, q, mm, below);
  const ok = q > 0n ? longOk || (below === 1n && !liquidatable(entry, capital, q, mm, hi)) : shortOk;
  if (!ok) return `e=${entry} c=${capital} q=${q} mm=${mm} liq=${liq}`;
  // Tight bracket (+-TIGHT units) for large prices: catches 1-unit rounding-direction
  // flips and tiny scale errors that the 1% band above tolerates.
  // Engine ceil() on notional/req shifts price by ~POS_SCALE/|q|/(1-mm) units, so only tight for large |q| and mm<=50%.
  if (liq > TIGHT_MIN && mm <= 5000n && (q < 0n ? -q : q) >= TIGHT_MIN_Q) {
    const tHi = liq + TIGHT;
    const tLo = liq - TIGHT;
    const tight = q > 0n
      ? !liquidatable(entry, capital, q, mm, tHi) && liquidatable(entry, capital, q, mm, tLo)
      : liquidatable(entry, capital, q, mm, tHi) && !liquidatable(entry, capital, q, mm, tLo);
    // computeLiqPrice floors: the long boundary price is itself still liquidatable,
    // the short one is not. A ceil flip lands on the wrong side of this.
    // Only for leverage >= 1x: with capital > notional the engine ceil noise exceeds 1 unit.
    const lev1 = capital <= cdiv((q < 0n ? -q : q) * entry, POS_SCALE);
    // strictFloor only on the fixed boundary grid: on random inputs sub-unit engine ceil noise can cross it.
    const floorSide = !strictFloor || !lev1 || (q > 0n ? liquidatable(entry, capital, q, mm, liq) : !liquidatable(entry, capital, q, mm, liq));
    if (!tight || !floorSide) return `tight e=${entry} c=${capital} q=${q} mm=${mm} liq=${liq}`;
  }
  return null;
}

// Boundary grid: tiny / mid / u64-scale sizes x entry prices x margin extremes
// (capital 1 = near-zero margin, ~2x notional = max leverage inverse) x mm extremes,
// both directions. Always run, regardless of seed.
function boundaryCases(): LiqCase[] {
  const out: LiqCase[] = [];
  const sizes = [1_000_000n, 10n ** 12n, 10n ** 15n, U64_MAX / 2n, U64_MAX];
  const entries = [1_000_000n, 10n ** 9n, 10n ** 12n];
  const mms = [0n, 1n, 500n, 5000n, 9998n];
  for (const absq of sizes) for (const entry of entries) {
    if (absq * entry < 10n ** 12n) continue; // dust, same filter as random sweep
    const notional = cdiv(absq * entry, POS_SCALE);
    for (const capital of [1n, notional / 20n + 1n, notional / 2n + 1n, notional * 2n + 10n]) {
      for (const mm of mms) for (const sign of [1n, -1n]) out.push({ entry, capital, q: absq * sign, mm });
    }
  }
  return out;
}

describe("computeLiqPrice property vs engine reference", () => {
  it(`boundary grid (zero/min margin, max leverage, mm extremes, long+short, tiny..u64 sizes) [seed=${SEED}]`, () => {
    const rnd = makeRng(SEED ^ 0xb0b0n);
    const cases = boundaryCases();
    const mismatches: string[] = [];
    for (const c of cases) {
      const m = checkLiq(c, rnd, true);
      if (m) mismatches.push(m);
    }
    expect(cases.length).toBeGreaterThan(400);
    expect(mismatches.slice(0, 10), `seed=${SEED} (replay: SDK_SEED=${SEED})`).toEqual([]);
  });

  it(`${N_LIQ} random positions: liq price brackets the engine boundary (within 1% + 2 units) [seed=${SEED}${HEAVY ? ", heavy" : ""}]`, () => {
    const rnd = makeRng(SEED);
    const mismatches: string[] = [];
    let cases = 0;
    for (let i = 0; i < N_LIQ; i++) {
      void rnd(10n); // lot exponent draw (display only); kept so the stream matches the original sweep
      const entry = 1n + rnd(10n ** BigInt(3 + Number(rnd(9n))));
      const q = (1n + rnd(10n ** BigInt(3 + Number(rnd(8n))))) * (rnd(2n) === 0n ? 1n : -1n);
      const absq = q < 0n ? -q : q;
      // Skip dust (<1e6 base units notional): engine ceil(notional)/ceil(req) dominates there.
      if (absq * entry < 10n ** 12n) { i--; continue; }
      const capital = 1n + rnd(cdiv(absq * entry, POS_SCALE) * 2n + 10n);
      const mm = rnd(9999n);
      cases++;
      const m = checkLiq({ entry, capital, q, mm }, rnd);
      if (m) mismatches.push(m);
    }
    expect(cases).toBe(N_LIQ);
    expect(mismatches.slice(0, 10), `seed=${SEED} (replay: SDK_SEED=${SEED})`).toEqual([]);
  });

  it(`computePreTradeLiqPrice: fee moves liq closer to entry (long up, short down) [seed=${SEED}]`, () => {
    const rnd = makeRng(SEED ^ 0xfee5n);
    for (let i = 0; i < N_FEE; i++) {
      const o = 1000n + rnd(10n ** 9n);
      const q = 1_000_000n + rnd(10n ** 9n);
      const m = cdiv(q * o, POS_SCALE) / 5n + 1n;
      const mm = rnd(2000n);
      const f0 = computePreTradeLiqPrice(o, m, q, mm, 0n, "long");
      const f1 = computePreTradeLiqPrice(o, m, q, mm, 50n, "long");
      const ctx = `seed=${SEED} i=${i} o=${o} m=${m} q=${q} mm=${mm}`;
      expect(f1, ctx).toBeGreaterThanOrEqual(f0);
      const g0 = computePreTradeLiqPrice(o, m, q, mm, 0n, "short");
      const g1 = computePreTradeLiqPrice(o, m, q, mm, 50n, "short");
      expect(g1, ctx).toBeLessThanOrEqual(g0);
    }
  });

  it("computeMarkPnl: sign/zero/negative oracle never throws", () => {
    expect(computeMarkPnl(5n, 10n, 0n)).toBe(0n);
    expect(() => computeMarkPnl(5n, 10n, -3n)).not.toThrow();
    expect(computeMarkPnl(-5_000_000n, 10n, 5n)).toBe(25n);
  });
});
