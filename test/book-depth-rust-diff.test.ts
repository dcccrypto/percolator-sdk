/**
 * Differential test: book depth and book tier in src/abi/growth-v19.ts (bookDepthFromPins, bookCapacityE6, bookDepthE6, bookTier)
 * against a BigInt line-by-line port of the program's Rust.
 *
 * Reference: percolator-prog `src/growth_v19.rs` on `feat/v22-rc23-2026-10-22` at c7442467
 * (`git show origin/feat/v22-rc23-2026-10-22:src/growth_v19.rs`):
 *   book_depth_from_pins :1691, book_capacity_e6 :1713, book_depth_e6 :1726, book_tier :1741, depth_tier_for :1628;
 *   constants BPS :33, DEFAULT_LAMBDA_BPS :40, DEPTH_MULT :268; `mul_div_floor` and `PIN_*` from `src/vault_lp_v18.rs` :20 / :637-640.
 *
 * Cast semantics kept exactly: `c_m` is u128, `stored_lambda_bps` u32, thresholds `[u64; 3]`; `saturating_mul` clamps at u128::MAX;
 * `mul_div_floor` is `checked_mul(..).map(/)` and `unwrap_or(0)` reads an overflow as 0; `book_depth_e6` narrows u128 -> u64 with
 * `u64::try_from(b).unwrap_or(u64::MAX)` (SATURATES, it does not truncate like `as u64`). A truncating port is kept as a control to
 * prove the harness sees the u64 boundary.
 *
 * Lead checked: "when c_m * lambda is above u64::MAX the Rust narrows to u64 and the TS does not". Result: the Rust saturates and the
 * TS also clamps at U64_MAX, so the two agree on every row (0 mismatches). Tests only: no cargo, no RPC.
 */
import { describe, expect, it } from "vitest";
import {
  bookCapacityE6,
  bookDepthE6,
  bookDepthFromPins,
  bookTier,
  GROWTH_PIN_BASE_SPREAD_BPS,
  GROWTH_PIN_IMPACT_K_BPS,
  GROWTH_PIN_MAX_TOTAL_BPS,
  GROWTH_PIN_TRADING_FEE_BPS,
} from "../src/abi/growth-v19.js";

// ---------------------------------------------------------------------------------------------
// Rust primitives and constants
// ---------------------------------------------------------------------------------------------

const U32_MAX = 0xffff_ffff;
const U64_MAX = (1n << 64n) - 1n;
const U128_MAX = (1n << 128n) - 1n;

// growth_v19.rs:33   pub const BPS: u128 = 10_000;
const BPS = 10_000n;
// growth_v19.rs:40   pub const DEFAULT_LAMBDA_BPS: u32 = 10_000;
const DEFAULT_LAMBDA_BPS = 10_000;
// growth_v19.rs:268  pub const DEPTH_MULT: u128 = 4;
const DEPTH_MULT = 4n;
// growth_v19.rs:1679 pub const BOOK_DEPTH_BAND_BPS: u32 = 200;
const BOOK_DEPTH_BAND_BPS = 200;
// vault_lp_v18.rs:637-640
const PIN_TRADING_FEE_BPS = 10;
const PIN_BASE_SPREAD_BPS = 10;
const PIN_MAX_TOTAL_BPS = 100;
const PIN_IMPACT_K_BPS = 50;

const asU128 = (x: bigint): bigint => {
  if (x < 0n || x > U128_MAX) throw new Error(`u128 overflow ${x}`); // Rust debug panics; never hit on in-domain rows
  return x;
};
const saturatingMulU128 = (a: bigint, b: bigint): bigint => (a * b > U128_MAX ? U128_MAX : a * b);
const checkedMulU128 = (a: bigint, b: bigint): bigint | null => (a * b > U128_MAX ? null : a * b);

// vault_lp_v18.rs:20
// pub fn mul_div_floor(a: u128, b: u128, d: u128) -> Option<u128> {
//     if d == 0 { return None; }
//     a.checked_mul(b).map(|p| p / d)
// }
function rustMulDivFloor(a: bigint, b: bigint, d: bigint): bigint | null {
  if (d === 0n) return null;
  const p = checkedMulU128(a, b);
  return p === null ? null : p / d;
}

// growth_v19.rs:1628
// pub fn depth_tier_for(depth_e6: u64, thresholds_e6: [u64; 3]) -> u8 {
//     let met = |t: u64| t != u64::MAX && depth_e6 >= t;
//     if depth_e6 == 0 { 0 } else if met(thresholds_e6[2]) { 3 } else if met(thresholds_e6[1]) { 2 }
//     else if met(thresholds_e6[0]) { 1 } else { 0 }
// }
function rustDepthTierFor(depthE6: bigint, th: readonly [bigint, bigint, bigint]): number {
  const met = (t: bigint): boolean => t !== U64_MAX && depthE6 >= t;
  if (depthE6 === 0n) return 0;
  else if (met(th[2])) return 3;
  else if (met(th[1])) return 2;
  else if (met(th[0])) return 1;
  else return 0;
}

// growth_v19.rs:1691
// pub fn book_depth_from_pins(cap_e6: u128, fixed_bps: u32, impact_k_bps: u32, max_total_bps: u32) -> u128 {
//     if max_total_bps < BOOK_DEPTH_BAND_BPS { return cap_e6; }
//     if fixed_bps >= BOOK_DEPTH_BAND_BPS { return 0; }
//     let room = (BOOK_DEPTH_BAND_BPS - fixed_bps) as u128;
//     let d = cap_e6.saturating_mul(DEPTH_MULT);
//     let n = crate::vault_lp_v18::mul_div_floor(d, room, (impact_k_bps as u128) + room).unwrap_or(0);
//     if n < cap_e6 { n } else { cap_e6 }
// }
function rustBookDepthFromPins(capE6: bigint, fixedBps: number, impactKBps: number, maxTotalBps: number): bigint {
  if (maxTotalBps < BOOK_DEPTH_BAND_BPS) return capE6;
  if (fixedBps >= BOOK_DEPTH_BAND_BPS) return 0n;
  const room = BigInt(BOOK_DEPTH_BAND_BPS - fixedBps); // u32 sub cannot underflow: fixed < 200 here
  const d = saturatingMulU128(capE6, DEPTH_MULT);
  const n = rustMulDivFloor(d, room, BigInt(impactKBps) + room) ?? 0n; // (k as u128) + room: <= 2^32 + 200, no overflow
  return n < capE6 ? n : capE6;
}

// growth_v19.rs:1713
// pub fn book_capacity_e6(c_m: u128, stored_lambda_bps: u32) -> u128 {
//     let lam = if stored_lambda_bps < DEFAULT_LAMBDA_BPS { stored_lambda_bps } else { DEFAULT_LAMBDA_BPS } as u128;
//     (c_m / BPS) * lam + (c_m % BPS) * lam / BPS
// }
function rustBookCapacityE6(cM: bigint, storedLambdaBps: number): bigint {
  const lam = BigInt(storedLambdaBps < DEFAULT_LAMBDA_BPS ? storedLambdaBps : DEFAULT_LAMBDA_BPS);
  // every intermediate is checked against u128 (lam <= 1e4 keeps (c/BPS)*lam <= c and (c%BPS)*lam < 1e8)
  return asU128(asU128((cM / BPS) * lam) + asU128((cM % BPS) * lam) / BPS);
}

// growth_v19.rs:1726
// pub fn book_depth_e6(c_m: u128, stored_lambda_bps: u32) -> u64 {
//     let b = book_depth_from_pins(book_capacity_e6(c_m, stored_lambda_bps),
//         PIN_BASE_SPREAD_BPS + PIN_TRADING_FEE_BPS, PIN_IMPACT_K_BPS, PIN_MAX_TOTAL_BPS);
//     u64::try_from(b).unwrap_or(u64::MAX)
// }
function rustBookDepthE6(cM: bigint, storedLambdaBps: number): bigint {
  const b = rustBookDepthFromPins(rustBookCapacityE6(cM, storedLambdaBps), PIN_BASE_SPREAD_BPS + PIN_TRADING_FEE_BPS, PIN_IMPACT_K_BPS, PIN_MAX_TOTAL_BPS);
  return b > U64_MAX ? U64_MAX : b; // u64::try_from(b).unwrap_or(u64::MAX): saturate
}

// growth_v19.rs:1741
// pub fn book_tier(c_m: u128, stored_lambda_bps: u32, thresholds_e6: [u64; 3]) -> u8 {
//     depth_tier_for(book_depth_e6(c_m, stored_lambda_bps), thresholds_e6)
// }
function rustBookTier(cM: bigint, storedLambdaBps: number, th: readonly [bigint, bigint, bigint]): number {
  return rustDepthTierFor(rustBookDepthE6(cM, storedLambdaBps), th);
}

// Control: the narrowing the lead suspected (`as u64` truncation). Not the program's semantics.
const truncBookDepthE6 = (cM: bigint, lam: number): bigint =>
  rustBookDepthFromPins(rustBookCapacityE6(cM, lam), PIN_BASE_SPREAD_BPS + PIN_TRADING_FEE_BPS, PIN_IMPACT_K_BPS, PIN_MAX_TOTAL_BPS) & U64_MAX;

// ---------------------------------------------------------------------------------------------
// Seeded generator (splitmix64)
// ---------------------------------------------------------------------------------------------

function rng(seed: bigint): () => bigint {
  let s = seed & U64_MAX;
  return () => {
    s = (s + 0x9e3779b97f4a7c15n) & U64_MAX;
    let z = s;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & U64_MAX;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & U64_MAX;
    return z ^ (z >> 31n);
  };
}

const LAMBDA_EDGES = [0, 1, 2, 4_999, 5_000, 9_999, 10_000, 10_001, 20_000, 65_535, 65_536, U32_MAX - 1, U32_MAX];
const BPS_EDGES = [0, 1, 99, 100, 101, 179, 180, 181, 198, 199, 200, 201, 10_000, 65_535, U32_MAX - 1, U32_MAX];

function pickLambda(r: () => bigint): number {
  const k = Number(r() % 4n);
  if (k <= 1) return LAMBDA_EDGES[Number(r() % BigInt(LAMBDA_EDGES.length))];
  if (k === 2) return Number(r() % 20_001n);
  return Number(r() & 0xffff_ffffn);
}

function pickBps(r: () => bigint): number {
  return Number(r() % 2n) === 0 ? BPS_EDGES[Number(r() % BigInt(BPS_EDGES.length))] : Number(r() % 2n) === 0 ? Number(r() % 400n) : Number(r() & 0xffff_ffffn);
}

/** c_m chosen so capacity = floor(c_m * min(lam,1e4) / 1e4) lands on / around u64::MAX, plus u64 / u128 edges and random widths. */
function pickCm(r: () => bigint, lam: number): bigint {
  const l = BigInt(Math.min(lam, DEFAULT_LAMBDA_BPS));
  const jitter = (r() % 2_000_001n) - 1_000_000n;
  const clampU128 = (x: bigint): bigint => (x < 0n ? 0n : x > U128_MAX ? U128_MAX : x);
  switch (Number(r() % 8n)) {
    case 0: // capacity around 2^64 (just either side of u64::MAX)
      return l === 0n ? clampU128(U64_MAX + jitter) : clampU128(((U64_MAX + 1n) * BPS) / l + jitter);
    case 1: // c_m around u64::MAX
      return clampU128(U64_MAX + jitter);
    case 2: // c_m around u64::MAX * 1e4 / lam with small offsets
      return l === 0n ? clampU128(U64_MAX * BPS + jitter) : clampU128((U64_MAX * BPS) / l + (r() % 20_001n) - 10_000n);
    case 3:
      return [0n, 1n, 9_999n, 10_000n, 10_001n, U64_MAX - 1n, U64_MAX, U64_MAX + 1n, U64_MAX * BPS, U128_MAX - 1n, U128_MAX][Number(r() % 11n)];
    case 4: // random below 2^64
      return r();
    case 5: // random u128
      return (r() << 64n) | r();
    case 6: { // random width 0..128
      const bits = r() % 129n;
      return bits === 0n ? 0n : (((r() << 64n) | r()) & ((1n << bits) - 1n));
    }
    default: // 2^64 * m for m in 1..2^20, plus jitter
      return clampU128((U64_MAX + 1n) * (1n + (r() % (1n << 20n))) + jitter);
  }
}

/** Thresholds at / around the computed depth and the u64 edges (the saturated U64_MAX threshold is never met). */
function pickThresholds(r: () => bigint, depth: bigint): [bigint, bigint, bigint] {
  const one = (): bigint => {
    switch (Number(r() % 6n)) {
      case 0: return depth;
      case 1: return depth === 0n ? 0n : depth - 1n;
      case 2: return depth >= U64_MAX ? U64_MAX : depth + 1n;
      case 3: return [0n, 1n, 25_000_000_000n, 100_000_000_000n, 500_000_000_000n, U64_MAX - 1n, U64_MAX][Number(r() % 7n)];
      default: return r();
    }
  };
  return [one(), one(), one()];
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

// default: seeded 3k-row sample per loop (boundary tables, PIN_* check and edge lists stay in full); SDK_HEAVY=1 runs the full 60k sweep.
const HEAVY = process.env.SDK_HEAVY === "1";
const ROWS = HEAVY ? 60_000 : 3_000;

describe("book depth / book tier vs Rust growth_v19.rs:1691-1741", () => {
  it("the SDK pins are the Rust PIN_* (vault_lp_v18.rs:637-640)", () => {
    expect([GROWTH_PIN_TRADING_FEE_BPS, GROWTH_PIN_BASE_SPREAD_BPS, GROWTH_PIN_MAX_TOTAL_BPS, GROWTH_PIN_IMPACT_K_BPS]).toEqual([
      PIN_TRADING_FEE_BPS, PIN_BASE_SPREAD_BPS, PIN_MAX_TOTAL_BPS, PIN_IMPACT_K_BPS,
    ]);
  });

  it("boundary table: u64::MAX narrowing saturates on both sides; truncation control differs", () => {
    const capAt = (c: bigint, l: number): bigint => rustBookCapacityE6(c, l);
    const rows: Array<[bigint, number]> = [
      [U64_MAX, 10_000], [U64_MAX + 1n, 10_000], [U64_MAX + 1n, U32_MAX], [U64_MAX + 1n, 0],
      [((U64_MAX + 1n) * BPS) / 9_999n, 9_999], [((U64_MAX + 1n) * BPS) / 9_999n - 1n, 9_999], [((U64_MAX + 1n) * BPS) / 9_999n + 1n, 9_999],
      [(U64_MAX + 1n) * BPS, 1], [(U64_MAX + 1n) * BPS - 1n, 1], [(U64_MAX + 1n) * BPS + BPS, 1],
      [U128_MAX, 10_000], [U128_MAX, U32_MAX], [U128_MAX, 1], [U128_MAX, 0], [0n, U32_MAX], [1n, 10_000], [9_999n, 1],
    ];
    let truncDiffers = 0;
    for (const [c, l] of rows) {
      const want = rustBookDepthE6(c, l);
      expect(bookCapacityE6(c, l)).toBe(capAt(c, l));
      expect(bookDepthE6(c, l)).toBe(want);
      expect(want <= U64_MAX).toBe(true);
      if (capAt(c, l) > U64_MAX) {
        expect(want).toBe(U64_MAX);
        if (truncBookDepthE6(c, l) !== want) truncDiffers++;
      }
      for (const th of [[U64_MAX - 1n, U64_MAX - 1n, U64_MAX - 1n], [U64_MAX, U64_MAX, U64_MAX], [1n, U64_MAX, U64_MAX - 1n]] as const) {
        expect(bookTier(c, l, th)).toBe(rustBookTier(c, l, th));
      }
    }
    // capacity exactly u64::MAX + 1 at lambda 1x: saturating gives tier 3 at T3 = u64::MAX - 1; truncation would give 0
    expect(rustBookTier(U64_MAX + 1n, 10_000, [1n, 2n, U64_MAX - 1n])).toBe(3);
    expect(rustDepthTierFor(truncBookDepthE6(U64_MAX + 1n, 10_000), [1n, 2n, U64_MAX - 1n])).toBe(0);
    expect(truncDiffers).toBeGreaterThan(0);
  });

  it("bookDepthFromPins: >= 60k rows (3k default, SDK_HEAVY=1 for 60k) over cap across u64/u128 and fixed / impact / max_total bps edges", () => {
    const r = rng(0x1209_b00c_d1ffn);
    let mismatches = 0, overflowRows = 0, aboveU64 = 0, satRows = 0;
    const firstBad: string[] = [];
    for (let i = 0; i < ROWS; i++) {
      const lam = pickLambda(r);
      const cap = Number(r() % 3n) === 0 ? rustBookCapacityE6(pickCm(r, lam), lam) : pickCm(r, lam);
      const fixed = pickBps(r), k = pickBps(r), maxTotal = pickBps(r);
      const want = rustBookDepthFromPins(cap, fixed, k, maxTotal);
      const got = bookDepthFromPins(cap, fixed, k, maxTotal);
      if (maxTotal >= BOOK_DEPTH_BAND_BPS && fixed < BOOK_DEPTH_BAND_BPS && checkedMulU128(saturatingMulU128(cap, DEPTH_MULT), BigInt(BOOK_DEPTH_BAND_BPS - fixed)) === null) overflowRows++;
      if (cap > U64_MAX) aboveU64++;
      if (maxTotal >= BOOK_DEPTH_BAND_BPS && fixed < BOOK_DEPTH_BAND_BPS && cap * DEPTH_MULT > U128_MAX) satRows++; // saturating_mul clamps d
      if (got !== want) {
        mismatches++;
        if (firstBad.length < 5) firstBad.push(`cap=${cap} fixed=${fixed} k=${k} max=${maxTotal} ts=${got} rust=${want}`);
      }
    }
    expect(firstBad).toEqual([]);
    expect(mismatches).toBe(0);
    expect(overflowRows).toBeGreaterThan(ROWS / 120); // the unwrap_or(0) branch is exercised
    expect(aboveU64).toBeGreaterThan(ROWS / 4);
    expect(satRows).toBeGreaterThan(ROWS / 600); // the saturating_mul branch is exercised
  }, 60_000);

  it("bookCapacityE6 / bookDepthE6 / bookTier: >= 60k rows (3k default, SDK_HEAVY=1 for 60k) with c_m * lambda across u64::MAX, lambda 0 / u32::MAX, boundary thresholds", () => {
    const r = rng(0xb00c_7135_0064n);
    let mismatches = 0, capAboveU64 = 0, saturated = 0, truncWouldDiffer = 0, tierAtBoundary = 0;
    const lamSeen = new Set<number>();
    const firstBad: string[] = [];
    for (let i = 0; i < ROWS; i++) {
      const lam = pickLambda(r);
      lamSeen.add(lam);
      const c = pickCm(r, lam);
      const cap = rustBookCapacityE6(c, lam);
      const depth = rustBookDepthE6(c, lam);
      const th = pickThresholds(r, depth);
      const tier = rustBookTier(c, lam, th);
      if (cap > U64_MAX) capAboveU64++;
      if (cap > U64_MAX && depth === U64_MAX) saturated++;
      if (truncBookDepthE6(c, lam) !== depth) truncWouldDiffer++;
      if (th.some((t) => t === depth || t === depth + 1n)) tierAtBoundary++;
      const gotCap = bookCapacityE6(c, lam), gotDepth = bookDepthE6(c, lam), gotTier = bookTier(c, lam, th);
      if (gotCap !== cap || gotDepth !== depth || gotTier !== tier) {
        mismatches++;
        if (firstBad.length < 5) firstBad.push(`c_m=${c} lam=${lam} th=${th} cap ${gotCap}/${cap} depth ${gotDepth}/${depth} tier ${gotTier}/${tier}`);
      }
    }
    expect(firstBad).toEqual([]);
    expect(mismatches).toBe(0);
    // coverage of the boundary the lead names
    expect(capAboveU64).toBeGreaterThan(ROWS / 4);
    expect(capAboveU64).toBeLessThan(ROWS);
    expect(saturated).toBe(capAboveU64); // every u128 capacity above u64::MAX saturates
    expect(truncWouldDiffer).toBeGreaterThan(ROWS / 10); // a truncating port would be caught by these rows
    expect(tierAtBoundary).toBeGreaterThan(ROWS / 4);
    for (const l of [0, 10_000, U32_MAX]) expect(lamSeen.has(l)).toBe(true);
  }, 60_000);
});
