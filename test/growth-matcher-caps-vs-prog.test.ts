/**
 * Differential: matcher ext-v3 caps (inventory cap + depth) the SDK predicts for a growth market vs a line-cited
 * port of percolator-prog `feat/v22-rc23-2026-10-22` @ a436ab26.
 *
 * Ported (u128 semantics: every `checked_mul` is `null` past 2^128 - 1; `saturating_mul` clamps):
 *   - vault_lp_v18.rs:20      mul_div_floor          (None on d == 0 or when the PRODUCT a*b overflows)
 *   - vault_lp_v18.rs:649     ENGINE_MAX_POSITION_ABS_Q (asserted equal to percolator::MAX_POSITION_ABS_Q at v16_program.rs:552-554)
 *   - growth_v19.rs:252       n_cap_q
 *   - growth_v19.rs:268       DEPTH_MULT
 *   - growth_v19.rs:272       liquidity_notional_e6
 *   - growth_v19.rs:648       growth_matcher_caps
 *   - growth_v19.rs:2288      n_cap_g8_q_dials
 *   - growth_v19.rs:2308      depth_cap_q_kappa
 *   - growth_v19.rs:2316/2325 lambda_depth_bps / kappa_depth_bps
 *   - growth_v19.rs:2433      growth_matcher_caps_g8
 *   - growth_v19.rs:2460      growth_matcher_caps_g8_dials
 *   - v16_program.rs:48109    growth_matcher_caps_view: calls growth_matcher_caps_g8_dials with the ctx dials
 *                             (growth_g8_ctx_view :47848: kappa = kappa_eff_bps(..), lambda_depth from smooth dials),
 *                             POS_SCALE and MAX_POSITION_ABS_Q. Here kappa / lambda_depth are free u32 inputs, so any
 *                             dial the ctx can produce (kappa != 4, != table values) is covered.
 *
 * Note: mul_div_floor is `a.checked_mul(b).map(|p| p / d)`, so n_cap_q fails when the intermediate
 * `c_m * lambda * pos_scale` overflows u128 even if the quotient would fit. The SDK's `num > U128_MAX` check is
 * therefore the same rule, not a stricter one (named cases below pin this).
 *
 * Default: 2,000 seeded cases (< 3 s). Full sweep: GROWTH_CAPS_DIFF_FULL=1 (200,000 cases).
 */
import { describe, it, expect } from "vitest";
import {
  nCapQ, liquidityNotionalE6, growthMatcherCapsV3, growthMatcherCapsG8, nCapG8Q, GROWTH_MAX_POSITION_ABS_Q, GROWTH_POS_SCALE,
  GROWTH_DEPTH_MULT,
} from "../src/abi/growth-v19.js";

// ── port (percolator-prog a436ab26) ──────────────────────────────────────────────────────────────
const U128 = (1n << 128n) - 1n;
const U64 = (1n << 64n) - 1n;
const U32 = (1n << 32n) - 1n;
const BPS = 10_000n; // growth_v19.rs:33
const DEFAULT_LAMBDA_BPS = 10_000n; // growth_v19.rs:40
const DEPTH_MULT = 4n; // growth_v19.rs:268
const ENGINE_MAX_POSITION_ABS_Q = 100_000_000_000_000n; // vault_lp_v18.rs:649
const POS_SCALE = 1_000_000n; // percolator::POS_SCALE

const checkedMul = (a: bigint, b: bigint): bigint | null => (a * b > U128 ? null : a * b);
const satMul = (a: bigint, b: bigint): bigint => (a * b > U128 ? U128 : a * b);

/** vault_lp_v18.rs:20 */
function mulDivFloor(a: bigint, b: bigint, d: bigint): bigint | null {
  if (d === 0n) return null;
  const p = checkedMul(a, b);
  return p === null ? null : p / d;
}
/** growth_v19.rs:252 */
function rsNCapQ(cM: bigint, lambda: bigint, price: bigint, posScale: bigint): bigint | null {
  if (price === 0n) return null;
  const x = checkedMul(cM, lambda);
  if (x === null) return null;
  const den = checkedMul(BPS, price);
  if (den === null) return null;
  return mulDivFloor(x, posScale, den);
}
/** growth_v19.rs:272 */
function rsLiq(cM: bigint, lambda: bigint): bigint | null {
  const x = checkedMul(cM, lambda);
  if (x === null) return null;
  return mulDivFloor(x, DEPTH_MULT, BPS);
}
type Caps = [bigint, bigint];
/** growth_v19.rs:648 */
function rsCaps(hlock: boolean, cM: bigint, lambda: bigint, price: bigint, posScale: bigint, maxPos: bigint): Caps {
  if (hlock) return [0n, 0n];
  let cap = rsNCapQ(cM, lambda, price, posScale) ?? 0n;
  if (cap > maxPos) cap = maxPos;
  if (cap === 0n) return [0n, 0n];
  return [cap, rsLiq(cM, lambda) ?? 0n];
}
/** growth_v19.rs:2308 */
function rsDepthCapQKappa(kappa: bigint, capDepth: bigint | null, price: bigint, posScale: bigint): bigint {
  if (capDepth === null) return U128;
  return rsNCapQ((capDepth * kappa) / BPS, DEFAULT_LAMBDA_BPS, price, posScale) ?? 0n;
}
/** growth_v19.rs:2288 */
function rsNCapG8Dials(clamp: boolean, cM: bigint, stored: bigint, lamD: bigint, kappa: bigint, capDepth: bigint | null, price: bigint, posScale: bigint): bigint | null {
  if (!clamp) return rsNCapQ(cM, stored, price, posScale);
  const lam = stored < lamD ? stored : lamD;
  const n = rsNCapQ(cM, lam, price, posScale);
  if (n === null) return null;
  const d = rsDepthCapQKappa(kappa, capDepth, price, posScale);
  return n < d ? n : d;
}
/** growth_v19.rs:2316 / 2325 */
const rsLambdaDepth = (tier: number): bigint => (tier === 2 ? 20_000n : tier === 3 ? 30_000n : DEFAULT_LAMBDA_BPS);
const rsKappaDepth = (tier: number): bigint => (tier === 1 || tier === 2 ? 10_000n : tier === 3 ? 20_000n : 5_000n);
/** growth_v19.rs:2460 */
function rsCapsG8Dials(
  hlock: boolean, clamp: boolean, cM: bigint, stored: bigint, lamD: bigint, kappa: bigint, capDepth: bigint | null, price: bigint,
  posScale: bigint, maxPos: bigint,
): Caps {
  if (!clamp) return rsCaps(hlock, cM, stored, price, posScale, maxPos);
  const lam = stored < lamD ? stored : lamD;
  if (capDepth === null) return rsCaps(hlock, cM, lam, price, posScale, maxPos);
  const nd = (capDepth * kappa) / BPS; // (u64 as u128) * (u32 as u128): < 2^96, no overflow
  if (hlock) return [0n, 0n];
  let cap = rsNCapG8Dials(true, cM, stored, lamD, kappa, capDepth, price, posScale) ?? 0n;
  if (cap > maxPos) cap = maxPos;
  if (cap === 0n) return [0n, 0n];
  const liqCapital = rsLiq(cM, lam) ?? 0n;
  const liqDepth = satMul(nd, DEPTH_MULT);
  return [cap, liqCapital < liqDepth ? liqCapital : liqDepth];
}
/** growth_v19.rs:2433 */
function rsCapsG8(hlock: boolean, clamp: boolean, cM: bigint, stored: bigint, tier: number, capDepth: bigint | null, price: bigint, posScale: bigint, maxPos: bigint): Caps {
  return rsCapsG8Dials(hlock, clamp, cM, stored, rsLambdaDepth(tier), rsKappaDepth(tier), capDepth, price, posScale, maxPos);
}

// ── seeded inputs ────────────────────────────────────────────────────────────────────────────────
function rng(seed: bigint): () => bigint {
  let s = seed & U64;
  return () => {
    // splitmix64
    s = (s + 0x9e3779b97f4a7c15n) & U64;
    let z = s;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & U64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & U64;
    return z ^ (z >> 31n);
  };
}

interface Case {
  cM: bigint; lambda: bigint; price: bigint; posScale: bigint; capDepth: bigint | null; kappa: bigint; lamD: bigint;
  maxPos: bigint; hlock: boolean; clamp: boolean; tier: number;
}

function gen(n: number, seed: bigint): Case[] {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Number(r() % BigInt(xs.length))]!;
  const below = (m: bigint): bigint => (m <= 0n ? 0n : ((r() << 64n) | r()) % (m + 1n));
  const jitter = (x: bigint): bigint => {
    const v = x + (r() % 7n) - 3n;
    return v < 0n ? 0n : v > U128 ? U128 : v;
  };
  const out: Case[] = [];
  for (let i = 0; i < n; i++) {
    const lambda = pick([0n, 1n, 5_000n, 10_000n, 20_000n, 30_000n, 100_000n, U32, below(100_000n), below(U32)]);
    const price = pick([0n, 1n, 2n, 1_000_000n, 150_000_000n, U64, below(1_000_000n), below(U64)]);
    const posScale = pick([POS_SCALE, POS_SCALE, POS_SCALE, POS_SCALE, 1n, 0n, below(U64)]);
    const lamNz = lambda === 0n ? 1n : lambda;
    const psNz = posScale === 0n ? 1n : posScale;
    // cM * lambda near 2^128 / pos_scale (the intermediate boundary), near 2^128 / lambda, near cap / liquidity edges, or random
    const cM = pick([
      () => jitter(U128 / (lamNz * psNz)),
      () => jitter(U128 / lamNz),
      () => jitter((U128 / POS_SCALE) / lamNz),
      () => jitter((ENGINE_MAX_POSITION_ABS_Q * BPS * (price === 0n ? 1n : price)) / (lamNz * psNz)),
      () => below(1n << 64n),
      () => below(U128),
      () => below(1_000_000_000_000n),
      () => 0n,
    ])();
    const capDepth = pick([null, 0n, 1n, U64, below(U64), below(1_000_000_000_000n)]);
    const kappa = pick([0n, 1n, 4n, 5_000n, 10_000n, 20_000n, 12_345n, U32, below(U32), below(40_000n)]);
    const lamD = pick([0n, 10_000n, 20_000n, 30_000n, U32, below(U32), below(40_000n)]);
    const maxPos = pick([ENGINE_MAX_POSITION_ABS_Q, ENGINE_MAX_POSITION_ABS_Q, 0n, 1n, U128, below(U128)]);
    out.push({
      cM, lambda, price, posScale, capDepth, kappa, lamD, maxPos,
      hlock: (r() & 3n) === 0n, clamp: (r() & 1n) === 0n, tier: Number(r() % 6n),
    });
  }
  return out;
}

const FULL = process.env.GROWTH_CAPS_DIFF_FULL === "1";
const N = FULL ? 200_000 : 2_000;
const s = (x: bigint | null): string => (x === null ? "null" : x.toString());

describe("growth matcher caps: SDK vs percolator-prog a436ab26 port", () => {
  it("constants match the program", () => {
    expect(GROWTH_MAX_POSITION_ABS_Q).toBe(ENGINE_MAX_POSITION_ABS_Q);
    expect(GROWTH_POS_SCALE).toBe(POS_SCALE);
    expect(GROWTH_DEPTH_MULT).toBe(DEPTH_MULT);
  });

  it("named boundaries: intermediate a*pos_scale at 2^128 (price 1 and price large), h-lock on/off, kappa != 4", () => {
    const aMax = U128 / POS_SCALE; // c_m * lambda with a * pos_scale <= 2^128 - 1
    for (const [a, price] of [[aMax, 1n], [aMax + 1n, 1n], [aMax + 1n, U64], [aMax, U64]] as const) {
      // lambda 1: cM == a
      expect(s(nCapQ(a, 1n, price))).toBe(s(rsNCapQ(a, 1n, price, POS_SCALE)));
      for (const hlock of [false, true]) {
        const v3 = growthMatcherCapsV3({ lambdaBps: 1 }, a, price, hlock);
        expect([v3.inventoryCapQ, v3.liquidityNotionalE6]).toEqual(rsCaps(hlock, a, 1n, price, POS_SCALE, ENGINE_MAX_POSITION_ABS_Q));
      }
    }
    // the program also fails closed when only the intermediate overflows (quotient would fit): checked_mul in mul_div_floor
    expect(rsNCapQ(aMax + 1n, 1n, U64, POS_SCALE)).toBeNull();
    expect(nCapQ(aMax + 1n, 1n, U64)).toBeNull();
    expect(rsNCapQ(aMax, 1n, 1n, POS_SCALE)).toBe(aMax * POS_SCALE / BPS);
    // clamp-enforced, cap depth, kappa 3 and 123_456 bps (not the table, not DEPTH_MULT)
    for (const kappa of [3, 123_456]) {
      for (const hlock of [false, true]) {
        const i = { clamp: true, cM: 5_000_000_000n, lambdaBps: 20_000, tier: 0, capDepth: 7_000_000_000n, priceE6: 1n, dials: { kappaBps: kappa, lambdaDepthBps: 15_000 } };
        const c = growthMatcherCapsG8({ ...i, hlockActive: hlock });
        expect([c.inventoryCapQ, c.liquidityNotionalE6]).toEqual(
          rsCapsG8Dials(hlock, true, i.cM, 20_000n, 15_000n, BigInt(kappa), i.capDepth, 1n, POS_SCALE, ENGINE_MAX_POSITION_ABS_Q),
        );
      }
    }
  });

  it(`seeded diff (${N} cases${FULL ? ", full sweep" : ""}): nCapQ, liquidityNotionalE6, growthMatcherCapsV3, nCapG8Q, growthMatcherCapsG8 (dials + tier)`, () => {
    const t0 = Date.now();
    const cases = gen(N, 0x5eed_1211n);
    const bad: string[] = [];
    let nullCap = 0;
    let nonZeroG8 = 0;
    const hit = { aBoundary: 0, clampDepth: 0, hlock: 0, kappaOff: 0, price1: 0 };
    for (const c of cases) {
      const lamNum = Number(c.lambda);
      const tag = JSON.stringify(c, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
      const n = nCapQ(c.cM, c.lambda, c.price, c.posScale);
      const rn = rsNCapQ(c.cM, c.lambda, c.price, c.posScale);
      if (s(n) !== s(rn)) bad.push(`nCapQ ${tag}: ${s(n)} vs ${s(rn)}`);
      if (rn === null) nullCap++;
      if (s(liquidityNotionalE6(c.cM, c.lambda)) !== s(rsLiq(c.cM, c.lambda))) bad.push(`liq ${tag}`);
      if (c.maxPos === ENGINE_MAX_POSITION_ABS_Q) {
        const v3 = growthMatcherCapsV3({ lambdaBps: lamNum }, c.cM, c.price, c.hlock, c.posScale);
        const rv3 = rsCaps(c.hlock, c.cM, c.lambda, c.price, c.posScale, c.maxPos);
        if (v3.inventoryCapQ !== rv3[0] || v3.liquidityNotionalE6 !== rv3[1]) bad.push(`capsV3 ${tag}: ${v3.inventoryCapQ},${v3.liquidityNotionalE6} vs ${rv3}`);
      }
      const base = { clamp: c.clamp, cM: c.cM, lambdaBps: lamNum, tier: c.tier, capDepth: c.capDepth, priceE6: c.price, posScale: c.posScale };
      const dials = { kappaBps: Number(c.kappa), lambdaDepthBps: Number(c.lamD) };
      const ng8 = nCapG8Q({ ...base, dials });
      const rng8 = rsNCapG8Dials(c.clamp, c.cM, c.lambda, c.lamD, c.kappa, c.capDepth, c.price, c.posScale);
      if (s(ng8) !== s(rng8)) bad.push(`nCapG8Q ${tag}: ${s(ng8)} vs ${s(rng8)}`);
      const g = growthMatcherCapsG8({ ...base, dials, hlockActive: c.hlock, maxPositionAbsQ: c.maxPos });
      const rg = rsCapsG8Dials(c.hlock, c.clamp, c.cM, c.lambda, c.lamD, c.kappa, c.capDepth, c.price, c.posScale, c.maxPos);
      if (g.inventoryCapQ !== rg[0] || g.liquidityNotionalE6 !== rg[1]) bad.push(`capsG8Dials ${tag}: ${g.inventoryCapQ},${g.liquidityNotionalE6} vs ${rg}`);
      if (rg[0] !== 0n) nonZeroG8++;
      const gt = growthMatcherCapsG8({ ...base, hlockActive: c.hlock, maxPositionAbsQ: c.maxPos });
      const rgt = rsCapsG8(c.hlock, c.clamp, c.cM, c.lambda, c.tier, c.capDepth, c.price, c.posScale, c.maxPos);
      if (gt.inventoryCapQ !== rgt[0] || gt.liquidityNotionalE6 !== rgt[1]) bad.push(`capsG8Tier ${tag}: ${gt.inventoryCapQ},${gt.liquidityNotionalE6} vs ${rgt}`);
      const a = c.cM * c.lambda;
      const prod = a * c.posScale; // intermediate within [2^127, 2^129): both sides of the u128 edge
      if (a <= U128 && prod >> 127n >= 1n && prod >> 129n === 0n) hit.aBoundary++;
      if (c.clamp && c.capDepth !== null) hit.clampDepth++;
      if (c.hlock) hit.hlock++;
      if (c.kappa !== 4n && c.kappa !== 5_000n && c.kappa !== 10_000n && c.kappa !== 20_000n) hit.kappaOff++;
      if (c.price === 1n) hit.price1++;
    }
    const ms = Date.now() - t0;
    console.info(`growth caps diff: ${N} cases, ${bad.length} mismatches, ${nullCap} n_cap None, ${nonZeroG8} non-zero G8 caps, ${ms} ms, hits ${JSON.stringify(hit)}`);
    expect(bad.slice(0, 5)).toEqual([]);
    expect(bad.length).toBe(0);
    // the generator actually reaches the regions the goal names
    expect(nullCap).toBeGreaterThan(N / 20);
    expect(nonZeroG8).toBeGreaterThan(N / 10);
    for (const v of Object.values(hit)) expect(v).toBeGreaterThan(N / 100);
    // wall-clock bound only outside coverage instrumentation (coverage runs 3-5x slower under load)
    const coverage = process.env.NODE_V8_COVERAGE !== undefined || "__coverage__" in globalThis;
    if (!FULL && !coverage) expect(ms).toBeLessThan(3_000);
  }, FULL ? 600_000 : 10_000);
});
