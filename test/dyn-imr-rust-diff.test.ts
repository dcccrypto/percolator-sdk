/**
 * Differential test: SDK `dynImrBps` (src/abi/growth-v19.ts) vs the program's `dyn_imr_bps`.
 *
 * Source: percolator-prog `feat/v22-rc23-2026-10-22` @ c7442467, `src/growth_v19.rs`, read with
 * `git show` (no cargo). The Rust body is ported line by line below (`rustDynImrBps`, lines
 * :292-:319) together with its primitive `mul_div_ceil_u128` (:243-:248) and its Kani spec
 * `spec::dyn_imr_bps` (:3038-:3067, with `spec::mul_div_ceil` :2969 and `spec::ceil_rel` :2940).
 * Constants: `BPS = 10_000` (:33), `MAX_IMR_BPS = 10_000` (:35).
 *
 * The comparison is exact: value for value and None for null, over >= 50k seeded rows plus the
 * named edge rows (lp=0, lp on the kink exactly, lp=nCap, lp=nCap+1, kink=0, kink=10000, base=0,
 * base=10000, nCap near the u128 limits, and the `span*(lhs-rhs)` overflow band).
 *
 * Utilisation display: `growth_v19.rs` has no utilisation display function (it only has the
 * N-2 `utilisation_fee_bps`). The nearest program quantity is `bond_v20.rs:342 bond_util_bps`, a
 * CLAMPED bond-coupon input (0 with no OI, 10_000 with n=0, saturates at 10_000). The last block
 * checks `utilizationBps` against it on the shared domain (0 < lp <= n, no overflow) and pins the
 * documented by-design differences outside it.
 */
import { describe, it, expect } from "vitest";
import { dynImrBps, utilizationBps, GROWTH_BPS, GROWTH_MAX_IMR_BPS } from "../src/abi/growth-v19.js";

const U16_MAX = (1n << 16n) - 1n;
const U64_MAX = (1n << 64n) - 1n;
const U128_MAX = (1n << 128n) - 1n;

// ---------------------------------------------------------------------------------------------
// Rust port (percolator-prog feat/v22-rc23-2026-10-22 c7442467 src/growth_v19.rs)
// ---------------------------------------------------------------------------------------------

const BPS = 10_000n; // :33  pub const BPS: u128 = 10_000;
const MAX_IMR_BPS = 10_000n; // :35  pub const MAX_IMR_BPS: u64 = 10_000;

function assertUint(v: bigint, max: bigint, what: string): void {
  if (v < 0n || v > max) throw new Error(`${what} out of its Rust type range: ${v}`);
}
/** `u128::checked_mul`. */
function checkedMulU128(a: bigint, b: bigint): bigint | null {
  const p = a * b;
  return p > U128_MAX ? null : p;
}
/** `u128::div_ceil` (d > 0). */
function divCeilU128(a: bigint, d: bigint): bigint {
  const q = a / d;
  return a % d === 0n ? q : q + 1n;
}

/** :243-:248 `mul_div_ceil_u128`. */
function rustMulDivCeilU128(a: bigint, b: bigint, d: bigint): bigint | null {
  if (d === 0n) return null; //                               :244-:246 if d == 0 { return None; }
  const p = checkedMulU128(a, b); //                           :247 a.checked_mul(b)?
  if (p === null) return null;
  return divCeilU128(p, d); //                                 :247 .div_ceil(d)
}

/**
 * :292-:319 `pub fn dyn_imr_bps(lp_abs_after: u128, n_cap: u128, base_imr_bps: u64, kink_bps: u16)
 * -> Option<u64>`. Inputs must lie in the Rust types; `null` is `None`.
 */
function rustDynImrBps(lpAbsAfter: bigint, nCap: bigint, baseImrBps: bigint, kinkBps: bigint): bigint | null {
  assertUint(lpAbsAfter, U128_MAX, "lp_abs_after");
  assertUint(nCap, U128_MAX, "n_cap");
  assertUint(baseImrBps, U64_MAX, "base_imr_bps");
  assertUint(kinkBps, U16_MAX, "kink_bps");
  // :298 if base_imr_bps > MAX_IMR_BPS || kink_bps as u128 > BPS { return None; }
  if (baseImrBps > MAX_IMR_BPS || kinkBps > BPS) return null;
  // :301 if n_cap == 0 || lp_abs_after > n_cap { return None; }
  if (nCap === 0n || lpAbsAfter > nCap) return null;
  // :304 let lhs = lp_abs_after.checked_mul(BPS)?;
  const lhs = checkedMulU128(lpAbsAfter, BPS);
  if (lhs === null) return null;
  // :305 let rhs = (kink_bps as u128).checked_mul(n_cap)?;
  const rhs = checkedMulU128(kinkBps, nCap);
  if (rhs === null) return null;
  // :306-:308 if lhs <= rhs { return Some(base_imr_bps); }
  if (lhs <= rhs) return baseImrBps;
  // :310 let span = (MAX_IMR_BPS - base_imr_bps) as u128;
  const span = MAX_IMR_BPS - baseImrBps;
  // :311 let den = n_cap.checked_mul(BPS - kink_bps as u128)?;
  const den = checkedMulU128(nCap, BPS - kinkBps);
  if (den === null) return null;
  // :312 let extra = mul_div_ceil_u128(span, lhs - rhs, den)?;
  const extra = rustMulDivCeilU128(span, lhs - rhs, den);
  if (extra === null) return null;
  // :313 let imr = (base_imr_bps as u128).checked_add(extra)?;
  const imr = baseImrBps + extra;
  if (imr > U128_MAX) return null;
  // :314-:318 Some(if imr > MAX_IMR_BPS as u128 { MAX_IMR_BPS } else { imr as u64 })
  return imr > MAX_IMR_BPS ? MAX_IMR_BPS : imr;
}

/** :2940 `spec::ceil_rel(p, d, q)`. */
function specCeilRel(p: bigint, d: bigint, q: bigint): boolean {
  if (d === 0n) return false;
  if (q === 0n) return p === 0n;
  const x = checkedMulU128(q - 1n, d);
  return x !== null && x < p && p - x <= d;
}
/** :2969 `spec::mul_div_ceil(a, b, d, r)`. */
function specMulDivCeil(a: bigint, b: bigint, d: bigint, r: bigint | null): boolean {
  const p = checkedMulU128(a, b);
  if (d === 0n || p === null) return r === null;
  return r !== null && specCeilRel(p, d, r);
}
/** :3038-:3067 `spec::dyn_imr_bps(lp, n, base, k, r) -> bool` (the Kani `ensures`). */
function specDynImrBps(lp: bigint, n: bigint, base: bigint, k: bigint, r: bigint | null): boolean {
  if (base > MAX_IMR_BPS || k > BPS || n === 0n || lp > n) return r === null;
  const lhs = checkedMulU128(lp, BPS);
  const rhs = checkedMulU128(k, n);
  if (lhs === null || rhs === null) return r === null;
  if (lhs <= rhs) return r === base;
  const span = MAX_IMR_BPS - base;
  const den = checkedMulU128(n, BPS - k);
  if (den === null) return r === null;
  const num = lhs - rhs;
  if (num > den) return r === null || r === MAX_IMR_BPS;
  if (r === null) return checkedMulU128(span, num) === null;
  return r >= base && r <= MAX_IMR_BPS && (num < den || r === MAX_IMR_BPS) && specMulDivCeil(span, num, den, r - base);
}

/** bond_v20.rs:342-:360 `bond_util_bps(max_side_oi_q, n_cap_q) -> u16`. */
function rustBondUtilBps(oi: bigint, n: bigint): bigint {
  if (oi === 0n) return 0n;
  if (n === 0n) return BPS;
  const p = checkedMulU128(oi, BPS);
  if (p === null) return BPS;
  const u = p / n;
  return u >= BPS ? BPS : u;
}

// ---------------------------------------------------------------------------------------------
// Row generation (seeded, deterministic)
// ---------------------------------------------------------------------------------------------

/** splitmix64 over bigint: deterministic across runs and platforms (BigInt.asUintN is the u64 wrap; same stream as `& U64_MAX`, ~2.6x faster). */
function rng(seed: bigint): () => bigint {
  let s = BigInt.asUintN(64, seed);
  return () => {
    s = BigInt.asUintN(64, s + 0x9e3779b97f4a7c15n);
    let z = s;
    z = BigInt.asUintN(64, (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n);
    z = BigInt.asUintN(64, (z ^ (z >> 27n)) * 0x94d049bb133111ebn);
    return z ^ (z >> 31n);
  };
}

type Row = { lp: bigint; n: bigint; base: bigint; kink: bigint; tag: string };

const N_LHS_LIMIT = U128_MAX / BPS; // largest lp with lp*1e4 <= u128::MAX

function genRows(seed: bigint, count: number): Row[] {
  const r = rng(seed);
  const below = (m: bigint): bigint => (m <= 0n ? 0n : r() % m); // [0, m)
  const u128 = (): bigint => (r() << 64n) | r();
  const bits = (): bigint => {
    const b = r() % 129n; // 0..128 bits
    return b === 0n ? 0n : u128() & ((1n << b) - 1n);
  };
  const pickBase = (): bigint => {
    switch (Number(r() % 16n)) {
      case 0: return 0n;
      case 1: return MAX_IMR_BPS;
      case 2: return MAX_IMR_BPS + 1n + below(5n); // out of range -> None
      case 3: return U64_MAX - below(3n); //         out of range (u64 edge) -> None
      default: return below(MAX_IMR_BPS + 1n);
    }
  };
  const pickKink = (): bigint => {
    switch (Number(r() % 16n)) {
      case 0: return 0n;
      case 1: return BPS;
      case 2: return BPS + 1n + below(5n); //        out of range -> None
      case 3: return U16_MAX - below(3n); //         out of range (u16 edge) -> None
      default: return below(BPS + 1n);
    }
  };
  const pickN = (): bigint => {
    switch (Number(r() % 10n)) {
      case 0: return 0n;
      case 1: return 1n + below(20n);
      case 2: return U128_MAX - below(1000n); //     n near u128::MAX
      case 3: return N_LHS_LIMIT - 5n + below(11n); // n*1e4 straddles u128::MAX
      case 4: return (U128_MAX / (1n + below(BPS))) - 2n + below(5n); // kink*n straddles u128::MAX
      case 5: return 1n + bits();
      case 6: return (1n + below(1n << 40n)) * BPS; // makes the exact kink point reachable
      default: return 1n + below(1n << (8n + below(120n)));
    }
  };
  const rows: Row[] = [];
  for (let i = 0; i < count; i++) {
    const base = pickBase();
    const kink = pickKink();
    const n = pickN();
    let lp: bigint;
    let tag: string;
    switch (Number(r() % 12n)) {
      case 0: lp = 0n; tag = "lp=0"; break;
      case 1: lp = n; tag = "lp=nCap"; break;
      case 2: lp = n + 1n; tag = "lp=nCap+1"; break;
      case 3: { // exact kink point lp*1e4 == kink*n when divisible, else its floor/ceil
        const kn = kink * n;
        lp = kn / BPS + (r() & 1n ? 0n : (kn % BPS === 0n ? 0n : 1n));
        tag = kn % BPS === 0n && lp * BPS === kn ? "lp=kink exact" : "lp=kink+-";
        break;
      }
      case 4: { // one step either side of the kink
        const kp = (kink * n) / BPS;
        lp = kp + 1n - below(3n);
        if (lp < 0n) lp = 0n;
        tag = "lp=kink+-1";
        break;
      }
      case 5: lp = N_LHS_LIMIT - 2n + below(5n); tag = "lp*1e4 near u128"; break;
      case 6: lp = n - below(1000n); if (lp < 0n) lp = 0n; tag = "lp near nCap"; break;
      default: lp = below(n + 2n); tag = "random"; break;
    }
    if (lp > U128_MAX) lp = U128_MAX;
    rows.push({ lp, n, base, kink, tag });
  }
  return rows;
}

/** Named edge rows (each also run through both functions). */
const EDGE_ROWS: Row[] = [
  { lp: 0n, n: 1_000_000n, base: 1_000n, kink: 5_000n, tag: "lp=0" },
  { lp: 500_000n, n: 1_000_000n, base: 1_000n, kink: 5_000n, tag: "lp=kink exact (lhs==rhs)" },
  { lp: 500_001n, n: 1_000_000n, base: 1_000n, kink: 5_000n, tag: "lp=kink+1" },
  { lp: 720_000n, n: 1_000_000n, base: 1_000n, kink: 5_000n, tag: "doc example 4960" },
  { lp: 1_000_000n, n: 1_000_000n, base: 1_000n, kink: 5_000n, tag: "lp=nCap -> 10000" },
  { lp: 1_000_001n, n: 1_000_000n, base: 1_000n, kink: 5_000n, tag: "lp=nCap+1 -> None" },
  { lp: 1n, n: 1_000_000n, base: 1_000n, kink: 0n, tag: "kink=0, lp=1" },
  { lp: 0n, n: 1_000_000n, base: 1_000n, kink: 0n, tag: "kink=0, lp=0 (lhs==rhs==0)" },
  { lp: 1_000_000n, n: 1_000_000n, base: 1_000n, kink: 10_000n, tag: "kink=10000, lp=nCap -> base" },
  { lp: 1_000_000n, n: 1_000_000n, base: 0n, kink: 5_000n, tag: "base=0, lp=nCap" },
  { lp: 500_001n, n: 1_000_000n, base: 0n, kink: 5_000n, tag: "base=0, just past kink" },
  { lp: 1_000_000n, n: 1_000_000n, base: 10_000n, kink: 5_000n, tag: "base=max (span 0)" },
  { lp: 1n, n: 1_000_000n, base: 10_001n, kink: 5_000n, tag: "base=max+1 -> None" },
  { lp: 1n, n: 1_000_000n, base: 1_000n, kink: 10_001n, tag: "kink=max+1 -> None" },
  { lp: 0n, n: 0n, base: 1_000n, kink: 5_000n, tag: "nCap=0 -> None" },
  { lp: U128_MAX, n: U128_MAX, base: 1_000n, kink: 5_000n, tag: "lp=n=u128::MAX (lhs overflow)" },
  { lp: N_LHS_LIMIT, n: N_LHS_LIMIT, base: 1_000n, kink: 5_000n, tag: "lp=n=floor(u128/1e4)" },
  { lp: N_LHS_LIMIT, n: N_LHS_LIMIT, base: 1_000n, kink: 0n, tag: "n*1e4 fits, kink=0" },
  { lp: N_LHS_LIMIT + 1n, n: N_LHS_LIMIT + 1n, base: 1_000n, kink: 0n, tag: "lhs just overflows" },
  { lp: 1n, n: U128_MAX, base: 1_000n, kink: 2n, tag: "kink*n overflows" },
  { lp: 1n, n: U128_MAX, base: 1_000n, kink: 1n, tag: "kink*n == u128::MAX fits -> base" },
  { lp: 1n, n: U128_MAX, base: 1_000n, kink: 0n, tag: "kink=0, den overflows" },
  { lp: 0n, n: U128_MAX, base: 1_000n, kink: 0n, tag: "kink=0, lp=0, n=u128::MAX -> base" },
  { lp: N_LHS_LIMIT, n: N_LHS_LIMIT, base: 0n, kink: 9_000n, tag: "span*num overflow band" },
  { lp: (1n << 100n), n: (1n << 100n), base: 0n, kink: 0n, tag: "span*num = 1e4*2^100*1e4 fits" },
  { lp: (1n << 112n), n: (1n << 112n), base: 0n, kink: 0n, tag: "span*num overflows" },
];

function diffRows(rows: Row[]): {
  mismatches: Array<Row & { sdk: bigint | null; rust: bigint | null }>;
  specFails: Row[];
  rustVals: Array<bigint | null>;
} {
  const mismatches: Array<Row & { sdk: bigint | null; rust: bigint | null }> = [];
  const specFails: Row[] = [];
  const rustVals: Array<bigint | null> = new Array(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const sdk = dynImrBps(row.lp, row.n, row.base, row.kink);
    const rust = rustDynImrBps(row.lp, row.n, row.base, row.kink);
    rustVals[i] = rust;
    if (sdk !== rust) mismatches.push({ ...row, sdk, rust });
    if (!specDynImrBps(row.lp, row.n, row.base, row.kink, sdk)) specFails.push(row);
  }
  return { mismatches, specFails, rustVals };
}

describe("dynImrBps vs prog growth_v19.rs:292 dyn_imr_bps (c7442467)", () => {
  it("SDK constants equal the Rust constants (:33, :35)", () => {
    expect(GROWTH_BPS).toBe(BPS);
    expect(GROWTH_MAX_IMR_BPS).toBe(MAX_IMR_BPS);
  });

  it("named edge rows: identical value / None, and the Rust port satisfies the Kani spec", () => {
    const { mismatches, specFails } = diffRows(EDGE_ROWS);
    expect(mismatches).toEqual([]);
    expect(specFails).toEqual([]);
    // Pin the expected values so a shared mistake in the port and the SDK cannot pass silently.
    const got = Object.fromEntries(EDGE_ROWS.map((e) => [e.tag, rustDynImrBps(e.lp, e.n, e.base, e.kink)]));
    expect(got).toEqual({
      "lp=0": 1_000n,
      "lp=kink exact (lhs==rhs)": 1_000n,
      "lp=kink+1": 1_001n, // ceil(9000 * 1e4 / (1e6 * 5e3)) = ceil(0.018) = 1
      "doc example 4960": 4_960n,
      "lp=nCap -> 10000": 10_000n,
      "lp=nCap+1 -> None": null,
      "kink=0, lp=1": 1_001n,
      "kink=0, lp=0 (lhs==rhs==0)": 1_000n,
      "kink=10000, lp=nCap -> base": 1_000n,
      "base=0, lp=nCap": 10_000n,
      "base=0, just past kink": 1n,
      "base=max (span 0)": 10_000n,
      "base=max+1 -> None": null,
      "kink=max+1 -> None": null,
      "nCap=0 -> None": null,
      "lp=n=u128::MAX (lhs overflow)": null,
      "lp=n=floor(u128/1e4)": null, // lhs fits, but span*num = 9000 * (lp*1e4 - 5000n) overflows
      "n*1e4 fits, kink=0": null, //   den = n*1e4 fits; span*num = 9000*lp*1e4 overflows
      "lhs just overflows": null,
      "kink*n overflows": null,
      "kink*n == u128::MAX fits -> base": 1_000n,
      "kink=0, den overflows": null,
      "kink=0, lp=0, n=u128::MAX -> base": 1_000n,
      "span*num overflow band": null,
      "span*num = 1e4*2^100*1e4 fits": 10_000n,
      "span*num overflows": null,
    });
  });

  it("60,000 seeded rows (>= 50k): zero value or null-vs-Some mismatches; every SDK result satisfies spec::dyn_imr_bps", () => {
    const rows = [...genRows(0x5eed_d1a1n, 30_000), ...genRows(0x0dd5_cafen, 30_000)];
    expect(rows.length).toBe(60_000);
    const { mismatches, specFails, rustVals } = diffRows(rows);

    // Coverage of the requested edge classes in the random rows.
    const inRange = (r: Row) => r.base <= MAX_IMR_BPS && r.kink <= BPS;
    const cov = {
      lp0: 0, kinkExact: 0, reachesArithmetic: 0, lpEqN: 0, lpEqNPlus1: 0, kink0: 0, kink10000: 0,
      base0: 0, baseMax: 0, nNearU128: 0, nStraddleLhs: 0, someResults: 0, noneResults: 0,
      aboveKinkSome: 0, overflowNone: 0,
    };
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const v = rustVals[i]; // same Rust port value diffRows computed, reused instead of recomputed
      const ok = inRange(r);
      if (r.lp === 0n) cov.lp0++;
      if (r.n > 0n && r.lp * BPS === r.kink * r.n && r.lp > 0n && r.kink < BPS && ok) cov.kinkExact++;
      if (ok && r.n > 0n && r.lp <= r.n) cov.reachesArithmetic++;
      if (r.n > 0n && r.lp === r.n) cov.lpEqN++;
      if (r.lp === r.n + 1n) cov.lpEqNPlus1++;
      if (r.kink === 0n) cov.kink0++;
      if (r.kink === BPS) cov.kink10000++;
      if (r.base === 0n) cov.base0++;
      if (r.base === MAX_IMR_BPS) cov.baseMax++;
      if (r.n > U128_MAX - 1000n) cov.nNearU128++;
      if (r.n >= N_LHS_LIMIT - 5n && r.n <= N_LHS_LIMIT + 5n) cov.nStraddleLhs++;
      if (v !== null) {
        cov.someResults++;
        if (r.lp * BPS > r.kink * r.n) cov.aboveKinkSome++;
      } else {
        cov.noneResults++;
        if (ok && r.n !== 0n && r.lp <= r.n) cov.overflowNone++;
      }
    }
    for (const [k, v] of Object.entries(cov)) expect(v, `edge class ${k}`).toBeGreaterThan(100);

    expect(mismatches.slice(0, 10)).toEqual([]);
    expect(mismatches.length).toBe(0);
    expect(specFails.slice(0, 10)).toEqual([]);
  }, 120_000);
});

describe("utilizationBps: growth_v19.rs has no utilisation display; vs bond_v20.rs:342 bond_util_bps", () => {
  it("agrees with bond_util_bps on the shared domain 0 < lp <= n, lp*1e4 <= u128::MAX (50k rows)", () => {
    const r = rng(0xb00d_0008n);
    const mismatches: Array<[bigint, bigint]> = [];
    let rows = 0;
    while (rows < 50_000) {
      const n = 1n + (((r() << 64n) | r()) & ((1n << (1n + (r() % 127n))) - 1n));
      const lp = 1n + ((((r() << 64n) | r())) % n);
      if (lp * BPS > U128_MAX) continue;
      rows++;
      if (utilizationBps(lp, n) !== rustBondUtilBps(lp, n)) mismatches.push([lp, n]);
    }
    expect(mismatches).toEqual([]);
  }, 120_000);

  it("documented by-design differences outside that domain (bond_util_bps clamps; display does not)", () => {
    expect([utilizationBps(0n, 0n), rustBondUtilBps(0n, 0n)]).toEqual([null, 0n]);
    expect([utilizationBps(1n, 0n), rustBondUtilBps(1n, 0n)]).toEqual([null, 10_000n]);
    expect([utilizationBps(2n, 1n), rustBondUtilBps(2n, 1n)]).toEqual([20_000n, 10_000n]);
    expect([utilizationBps(U128_MAX, U128_MAX), rustBondUtilBps(U128_MAX, U128_MAX)]).toEqual([10_000n, 10_000n]);
    expect([utilizationBps(0n, 5n), rustBondUtilBps(0n, 5n)]).toEqual([0n, 0n]);
  });
});
