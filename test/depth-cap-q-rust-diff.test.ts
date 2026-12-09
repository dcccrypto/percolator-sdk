/**
 * Differential test: the depth-driven position cap (max open size per tier) against the Rust it mirrors, row by row.
 *
 * Rust source: percolator-prog `feat/v22-rc23-2026-10-22` @ c7442467c7c99f502307e395cf7160435fa14e38
 *   - `src/growth_v19.rs` (quoted as `gv19.rs:LINE`), lines 2308-2397:
 *       depth_cap_q_kappa :2308, lambda_depth_bps :2316, kappa_depth_bps :2325, lambda_eff_bps :2378,
 *       depth_notional_cap_e6 :2390, depth_cap_q :2397
 *   - n_cap_q `gv19.rs:252-259`, BPS `gv19.rs:33`, DEFAULT_LAMBDA_BPS `gv19.rs:40`
 *   - mul_div_floor `src/vault_lp_v18.rs:20-25`
 * The port below is written from that text at the Rust widths (u8 tier, u32 bps, u64 depth/price, u128 pos_scale and
 * results) with Option kept as `null`. No cargo is run.
 *
 * Why it matters: a TS cap ABOVE the program's lets the app quote an order the program refuses; one BELOW hides size.
 */
import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { lambdaDepthBps, kappaDepthBps, lambdaEffBps, depthNotionalCapE6, depthCapQ, depthCapQKappa } from "../src/abi/growth-v19.js";

const U32_MAX = 0xffff_ffffn;
const U64_MAX = (1n << 64n) - 1n;
const U128_MAX = (1n << 128n) - 1n;

// ---------------------------------------------------------------------------------------------------------------------
// Rust port. Width asserts stand in for the Rust parameter types; `chk` is u128 `checked_mul` (None past u128::MAX).
// ---------------------------------------------------------------------------------------------------------------------
function width(name: string, v: bigint, max: bigint): bigint {
  if (v < 0n || v > max) throw new Error(`${name}=${v} outside its Rust width`);
  return v;
}
const u8 = (v: number): number => Number(width("tier", BigInt(v), 255n));
const chk = (a: bigint, b: bigint): bigint | null => (a * b > U128_MAX ? null : a * b);

const BPS = 10_000n; // gv19.rs:33 `pub const BPS: u128 = 10_000`
const DEFAULT_LAMBDA_BPS = 10_000n; // gv19.rs:40

/** vault_lp_v18.rs:20-25 `mul_div_floor(a, b, d)`: None on d == 0 or a*b overflow, else floor(a*b/d). */
function rsMulDivFloor(a: bigint, b: bigint, d: bigint): bigint | null {
  if (d === 0n) return null;
  const p = chk(a, b);
  return p === null ? null : p / d;
}
/** gv19.rs:252-259 `n_cap_q(c_m: u128, lambda_bps: u32, price_e6: u64, pos_scale: u128) -> Option<u128>`. */
function rsNCapQ(cM: bigint, lambdaBps: bigint, priceE6: bigint, posScale: bigint): bigint | null {
  width("c_m", cM, U128_MAX); width("lambda_bps", lambdaBps, U32_MAX); width("price_e6", priceE6, U64_MAX); width("pos_scale", posScale, U128_MAX);
  if (priceE6 === 0n) return null; // :253-255
  const x = chk(cM, lambdaBps); // :256
  if (x === null) return null;
  const den = chk(BPS, priceE6); // :257
  if (den === null) return null;
  return rsMulDivFloor(x, posScale, den); // :258
}
/** gv19.rs:2308-2313 `depth_cap_q_kappa(kappa_bps: u32, cap_depth_e6: Option<u64>, price_e6: u64, pos_scale: u128) -> u128`. */
function rsDepthCapQKappa(kappaBps: bigint, capDepth: bigint | null, priceE6: bigint, posScale: bigint): bigint {
  width("kappa_bps", kappaBps, U32_MAX);
  if (capDepth === null) return U128_MAX; // :2310 None => u128::MAX
  width("cap_depth_e6", capDepth, U64_MAX);
  // :2311 Some(d) => n_cap_q((d as u128) * (kappa_bps as u128) / BPS, DEFAULT_LAMBDA_BPS, price_e6, pos_scale).unwrap_or(0)
  return rsNCapQ((capDepth * kappaBps) / BPS, DEFAULT_LAMBDA_BPS, priceE6, posScale) ?? 0n;
}
/** gv19.rs:2316-2322 `lambda_depth_bps(tier: u8) -> u32`: 2 => 20_000, 3 => 30_000, _ => DEFAULT_LAMBDA_BPS. */
function rsLambdaDepthBps(tier: number): number {
  switch (u8(tier)) {
    case 2: return 20_000;
    case 3: return 30_000;
    default: return Number(DEFAULT_LAMBDA_BPS);
  }
}
/** gv19.rs:2325-2331 `kappa_depth_bps(tier: u8) -> u32`: 1 | 2 => 10_000, 3 => 20_000, _ => 5_000. */
function rsKappaDepthBps(tier: number): number {
  switch (u8(tier)) {
    case 1: case 2: return 10_000;
    case 3: return 20_000;
    default: return 5_000;
  }
}
/** gv19.rs:2378-2385 `lambda_eff_bps(stored_lambda_bps: u32, tier: u8) -> u32` = min(stored, lambda_depth(tier)). */
function rsLambdaEffBps(stored: number, tier: number): number {
  width("stored_lambda_bps", BigInt(stored), U32_MAX);
  const d = rsLambdaDepthBps(tier);
  return stored < d ? stored : d;
}
/** gv19.rs:2390-2392 `depth_notional_cap_e6(tier: u8, cap_depth_e6: Option<u64>) -> Option<u128>`. */
function rsDepthNotionalCapE6(tier: number, capDepth: bigint | null): bigint | null {
  const k = BigInt(rsKappaDepthBps(tier));
  return capDepth === null ? null : (width("cap_depth_e6", capDepth, U64_MAX) * k) / BPS;
}
/** gv19.rs:2397-2399 `depth_cap_q(tier, cap_depth_e6, price_e6, pos_scale) -> u128` = depth_cap_q_kappa(kappa_depth_bps(tier), ..). */
function rsDepthCapQ(tier: number, capDepth: bigint | null, priceE6: bigint, posScale: bigint): bigint {
  return rsDepthCapQKappa(BigInt(rsKappaDepthBps(tier)), capDepth, priceE6, posScale);
}

// ---------------------------------------------------------------------------------------------------------------------
// Grid
// ---------------------------------------------------------------------------------------------------------------------
const TIERS = Array.from({ length: 256 }, (_, t) => t); // u8 domain; 4..255 are out of the table
const CAP_DEPTHS: (bigint | null)[] = [null, 0n, 1n, 1_999n, 150_000_000_000n, U64_MAX];
const PRICES = [0n, 1n, 1_000_000n, 123_456_789n, U64_MAX];
const POS_SCALES = [1n, 1_000_000n, U128_MAX / 10_000n, U128_MAX];
const STORED_LAMBDAS = [0, 1, 10_000, 20_000, 30_000, Number(U32_MAX)];
const KAPPAS = [0n, 1n, 253n, 5_000n, 10_000n, 20_000n, 30_000n, U32_MAX];

/** xorshift64 over bigint: fixed seed, reproducible. */
function rng(seed: bigint): (max: bigint) => bigint {
  let s = seed & U64_MAX;
  return (max) => {
    s ^= (s << 13n) & U64_MAX; s ^= s >> 7n; s ^= (s << 17n) & U64_MAX;
    return max === U64_MAX ? s : s % (max + 1n);
  };
}

type Tally = { rows: number; valueMismatch: number; nullMismatch: number; overLarge: number; underLarge: number; first: string[] };
const tally = (): Tally => ({ rows: 0, valueMismatch: 0, nullMismatch: 0, overLarge: 0, underLarge: 0, first: [] });
function cmp(t: Tally, label: string, ts: bigint | number | null, rs: bigint | number | null): void {
  t.rows++;
  if (ts === rs) return;
  if ((ts === null) !== (rs === null)) t.nullMismatch++;
  else {
    t.valueMismatch++;
    if (BigInt(ts as bigint | number) > BigInt(rs as bigint | number)) t.overLarge++; else t.underLarge++;
  }
  if (t.first.length < 5) t.first.push(`${label}: ts=${String(ts)} rust=${String(rs)}`);
}

function run(): Record<string, Tally> {
  const r: Record<string, Tally> = {
    lambdaDepthBps: tally(), kappaDepthBps: tally(), lambdaEffBps: tally(), depthNotionalCapE6: tally(), depthCapQ: tally(), depthCapQKappa: tally(),
  };
  for (const t of TIERS) {
    cmp(r.lambdaDepthBps!, `tier ${t}`, lambdaDepthBps(t), rsLambdaDepthBps(t));
    cmp(r.kappaDepthBps!, `tier ${t}`, kappaDepthBps(t), rsKappaDepthBps(t));
    for (const s of STORED_LAMBDAS) cmp(r.lambdaEffBps!, `stored ${s} tier ${t}`, lambdaEffBps(s, t), rsLambdaEffBps(s, t));
    for (const d of CAP_DEPTHS) {
      cmp(r.depthNotionalCapE6!, `tier ${t} depth ${String(d)}`, depthNotionalCapE6(t, d), rsDepthNotionalCapE6(t, d));
      for (const p of PRICES) for (const ps of POS_SCALES) {
        cmp(r.depthCapQ!, `tier ${t} depth ${String(d)} price ${p} ps ${ps}`, depthCapQ(t, d, p, ps), rsDepthCapQ(t, d, p, ps));
      }
    }
  }
  for (const k of KAPPAS) for (const d of CAP_DEPTHS) for (const p of PRICES) for (const ps of POS_SCALES) {
    cmp(r.depthCapQKappa!, `kappa ${k} depth ${String(d)} price ${p} ps ${ps}`, depthCapQKappa(Number(k), d, p, ps), rsDepthCapQKappa(k, d, p, ps));
  }
  // Seeded random rows over the full widths (tier u8, depth u64 or null, price u64, pos_scale u128, kappa u32).
  const R = rng(0x9e37_79b9_7f4a_7c15n);
  for (let i = 0; i < 20_000; i++) {
    const t = Number(R(255n));
    const d = R(15n) === 0n ? null : R(3n) === 0n ? R(1_000_000n) : R(U64_MAX);
    const p = R(7n) === 0n ? R(3n) : R(3n) === 0n ? R(10_000_000n) : R(U64_MAX);
    const ps = [1n, 1_000_000n, R(U64_MAX) * (R(U64_MAX) + 1n)][Number(R(2n))]!;
    cmp(r.depthCapQ!, `rnd ${i} tier ${t} depth ${String(d)} price ${p} ps ${ps}`, depthCapQ(t, d, p, ps), rsDepthCapQ(t, d, p, ps));
    const k = R(U32_MAX);
    cmp(r.depthCapQKappa!, `rnd ${i} kappa ${k} depth ${String(d)} price ${p} ps ${ps}`, depthCapQKappa(Number(k), d, p, ps), rsDepthCapQKappa(k, d, p, ps));
    const s = Number(R(U32_MAX));
    cmp(r.lambdaEffBps!, `rnd ${i} stored ${s} tier ${t}`, lambdaEffBps(s, t), rsLambdaEffBps(s, t));
  }
  return r;
}

describe("depth cap (max open size per tier): SDK == Rust gv19.rs:2308-2397", () => {
  const res = run();
  const total = Object.values(res).reduce((a, t) => a + t.rows, 0);
  writeFileSync("/tmp/depth-cap-q-rust-diff.json", JSON.stringify({ total, ...res }, null, 1));

  it(">= 50k rows compared", () => {
    expect(total).toBeGreaterThanOrEqual(50_000);
  });
  for (const [fn, t] of Object.entries(res)) {
    it(`${fn}: 0 value and 0 null-vs-Some mismatches over ${t.rows} rows`, () => {
      expect({ fn, valueMismatch: t.valueMismatch, nullMismatch: t.nullMismatch, overLarge: t.overLarge, underLarge: t.underLarge, first: t.first })
        .toEqual({ fn, valueMismatch: 0, nullMismatch: 0, overLarge: 0, underLarge: 0, first: [] });
    });
  }

  // Pinned points from the Rust text (independent of the port loop).
  it("gv19.rs:2316-2331 out-of-table tiers 4..255 take the default arm: lambda_depth 1x, kappa 0.5x", () => {
    for (const t of [4, 5, 127, 255]) {
      expect(lambdaDepthBps(t), `lambda tier ${t}`).toBe(10_000);
      expect(kappaDepthBps(t), `kappa tier ${t}`).toBe(5_000);
    }
  });
  it("gv19.rs:2390-2392 null stays null, Some(0) stays Some(0) (closed to opens)", () => {
    expect(depthNotionalCapE6(3, null)).toBeNull();
    expect(depthNotionalCapE6(3, 0n)).toBe(0n);
    expect(depthCapQ(3, 0n, 1_000_000n)).toBe(0n);
    expect(depthCapQ(3, null, 1_000_000n)).toBe(U128_MAX);
  });
  it("gv19.rs:2311 + :253 zero price and u128 overflow fail closed to 0 (not u128::MAX)", () => {
    expect(depthCapQ(1, 1_000n, 0n)).toBe(0n);
    expect(depthCapQ(3, U64_MAX, 1n, U128_MAX)).toBe(0n);
  });
});
